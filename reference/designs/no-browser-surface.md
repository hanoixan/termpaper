# No browser surface

Termpaper is drawn with a web engine (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux), but nothing it shows may give that away. Every menu, key, gesture, prompt and page is Termpaper's own. This applies to the app's windows and to the pages programs show in them.

## The rule

- **Menus.** A right click shows a Termpaper menu or nothing:
  - a pane shows its own menu at Shift+right click (Ctrl+Shift+click on macOS), or at the menu key or Shift+F10 (Windows and Linux); a plain right click in a pane is the terminal's: a program reading the mouse gets it, and otherwise it does nothing;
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
  - downloads, history and favorites (Ctrl+J/H/D);
  - on Linux, GTK's emoji chooser (Ctrl+. and Ctrl+; in any text field, xterm's helper textarea included).

  In a pane these keys are the program's: xterm sends them on as terminal keys (Ctrl+R reaches readline, F5 a program, Ctrl+F the shell). Termpaper's own shortcuts are unchanged.
- **Other surfaces.** None of these appear:
  - the link status bubble;
  - permission prompts: the clipboard, notifications, location, camera and microphone, screen capture, MIDI, sensors, local fonts, window management, pointer lock, file access, the multiple-downloads prompt (a single download is no permission: the programs' frames have no `allow-downloads`, so none starts, and the app's document starts none);
  - autofill and password prompts;
  - spellcheck squiggles, autocorrect and autocapitalization in the app's text fields;
  - the engine's error and crash pages (after a renderer crash the window reloads, see `crash.rs`);
  - the engine's script dialogs (alert, confirm, prompt, the leave-page question), which name the app's internal address ("tauri.localhost says") and hold the window's page until answered;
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
| `AreDefaultScriptDialogsEnabled` | false (no handler: none shows, a confirm answers no) |
| `AreDevToolsEnabled` | debug builds only |

**Linux (WebKitGTK).** `engine::linux::guard`, for each view as it is made:
- WebKitGTK takes a text field's key bindings from a GtkTextView of its own, whose Ctrl+. and Ctrl+; open GTK's emoji chooser over the field (and the keys after them go into its search box). Both are taken out of GtkTextView's class bindings, once per process: they are then ordinary keys, which xterm handles as on Windows and macOS. The rest of those bindings are the field's own editing (moves, deletes, select all, cut, copy and paste, Insert's overwrite); in a pane xterm takes every key first and prevents the ones it sends.
- The view's `script-dialog` signal is answered "handled": no alert, confirm or prompt of the engine's shows (a confirm answers no). WKWebView shows none either: wry's UI delegate does not implement the script panels, so WebKit answers them itself.
- The view's `context-menu` signal is answered "handled", so its own menu (Back, Reload, Inspect, Insert Emoji and the rest) never shows, wherever a right click or the menu key lands, the programs' pages included. The app's menus are its documents', which see the event first.
- A touchpad pinch would zoom the page (WebKitGTK's own gesture): the view's `event` signal stops it there. A touchscreen pinch has not been checked (no touchscreen); the page's own zoom keys and Ctrl+wheel are prevented as on every platform.
- A middle click: WebKitGTK pastes the primary selection into the text field under it, xterm's helper textarea included, past Termpaper's paste (GTK's `gtk-enable-primary-paste` does not stop it). In a pane, `src/primary-selection.ts` prevents the click's mouseup, which keeps WebKitGTK from pasting, and pastes the primary selection itself through the pane (xterm's paste: bracketed when asked, then the pane's input with its flow control and progress); while the program takes mouse reports the click is the program's, and Shift+middle click pastes. What is selected in a pane becomes the primary selection, as in other Linux terminals. Settings' text fields keep GTK's paste (the Linux convention for a text field).
- Left as they are, being the desktop's, not the engine's: the input method's own keys (GTK's simple input method takes Ctrl+Shift+U for a code point, IBus and Fcitx have their hotkeys), as in every GTK app and terminal.
- Not restyled: Settings' drop-down lists (`<select>`) open GTK's popup menu and its color fields GTK's color chooser, which look like GTK, not Termpaper (Windows shows Chromium's own; backlog).
- This is GTK 3's (webkit2gtk-4.1, as wry uses): GtkBindingSet is gone in GTK 4, so a move to webkitgtk-6.0 needs another way to unbind the keys. `src-tauri/tests/webkitgtk_keys.rs` would catch the chooser coming back.

**Every platform.**
- **Permissions.** The app asks the engine for none, and refuses every request a document makes (`engine::permission`, given to `tauri::Builder::on_permission_request`, so it is every webview's: WebView2's `PermissionRequested`, WebKitGTK's `permission-request`, WKWebView's media capture decision, which wry would otherwise grant), the programs' pages included, so the engine shows no prompt. The first refusal of each kind in a window is logged, and the rest counted. A decision the engine saved in an old profile before this (WebView2 keeps one, as when the user answered its clipboard dialog) still stands, and the engine does not ask the app again: harmless, as the app's code no longer calls those APIs and the frames' opaque origins save none. Autoplay alone is left to the engine's policy (the window's `--autoplay-policy`), which asks no one.
- **The clipboard.** Termpaper reads and writes the system clipboard itself (`src/clipboard.ts`, through `src-tauri/src/clipboard.rs`: the Win32 clipboard, the general NSPasteboard, GTK's CLIPBOARD), never through the engine's clipboard API, whose read asks for a permission in the engine's own prompt (WebView2's dialog; WKWebView's Paste callout). The pane menu's Paste pastes what it reads through the pane (xterm's paste, bracketed when asked, then the pane's input), and a text field's menu inserts it. A lint rule (`eslint.config.js`) keeps `navigator.clipboard` (however reached) and `execCommand` copy, cut and paste out of the app's code. Off the Mac, a read through the command of more than 64 MiB pastes nothing, and the pane's strip says why (the Mac's native paste is WebKit's, as Cmd+V's, with no such cap) (as it does when another program holds the clipboard).
- **macOS's paste alert.** macOS 15.4 and later can show its own "Allow Paste" alert when an app reads another app's pasteboard other than by a native paste (Cmd+V, the Edit menu, AppKit's `paste:`): `NSPasteboard.accessBehavior` is `default` (ask) for an app that has never shown it, then `ask`, `alwaysAllow` or `alwaysDeny` as the user chooses in System Settings > Privacy & Security > Paste from Other Apps. No API or entitlement avoids it for a read through a command. So on the Mac the pane menu's Paste and a text field's menu Paste are native pastes: the pane's xterm textarea (or the field) gets the keyboard, and AppKit's `paste:` is sent to the window's WKWebView (`clipboard.rs` `native_paste`), which pastes as Cmd+V does; the page gets a paste event, which xterm turns into the pane's paste (bracketed when asked, then the pane's input and its progress). Whether AppKit counts that `paste:`, sent after a click in an HTML menu, as the user's own is for a hand check on an installed app whose behavior is `default`; if it does not, the pane menu becomes a native NSMenu on the Mac. The dev harness's `app.clipboardAccess` says what the Mac reports.

Each part of the app's documents does its share:
- `src/context-menu.ts`, in the app's document:
  - prevents the engine's menu everywhere and draws Termpaper's menu for text fields;
  - prevents the engine's shortcuts everywhere but in the terminal, whose keys xterm sends to the program and whose defaults it prevents itself;
  - stops autoscroll, the history buttons and drags out of the chrome;
  - turns spellcheck, autocorrect and autofill off in text fields;
  - styles out selection, drag images, focus rings and scrollbars.
- The page runtime (`src/protocol/page-runtime.ts`) prevents the engine's menu in every program page.
- Frames are sandboxed without `allow-modals`, so a page cannot open the print dialog or an alert.

**Links.** A link in a pane (a web link found in the text, or an OSC 8 hyperlink) never reaches the engine: xterm's own handlers called `window.open` and, for OSC 8, the engine's `confirm` ("tauri.localhost says: Do you want to navigate to ..."), which held the window's page until answered. Every activation goes through `src/links.ts`: only the user's own Ctrl+click (Cmd+click on the Mac), without Alt, opens one, by the app's commands (`src-tauri/src/links.rs`: `link_check` judges, `open_link` judges again, opens only what the question showed, and hands it to the system's default handler: ShellExecute, `open`, `xdg-open`). A click and a drag are told apart by one rule for the link and the rectangle selection (`src/click-slop.ts`): a Ctrl+click leaves no rectangle behind, so the next Ctrl+C still reaches the program, and a Ctrl+drag over a link selects and opens nothing. The owner's rule, on the link with control, bidi and zero-width characters and surrounding whitespace taken out: http, https and mailto open at once (a mailto: link's attachment parameters dropped); any other scheme, and a file: link to a document or a folder, asks first in Termpaper's own question (`src/link-confirm.ts`: the address, or the real path a file: link resolves to, its scheme, the program that opens it, Open and Cancel); refused outright and logged by scheme and kind alone are the schemes of contract.json's `REFUSED_LINK_SCHEMES` (script and inline documents, remote login and sessions such as ssh:, rdp: and vnc:, network file systems such as smb: and ftp:, and Windows' abused protocol handlers, with sources; one list for both sides), a drive's path parsed as a scheme (`C:\...`), and a file: link to another machine (a host, UNC in any spelling, a mapped network drive or a network mount, found from the drive type or the mount table before the target is touched), to a file whose type is a program's or a script's, or whose handler runs code or connects somewhere (either rule refuses: `src-tauri/src/link_handlers.rs` asks the system what would open it, and an interpreter, shell, terminal, script host, installer, remote-access client, disk image mounter or Java launcher refuses it, a wrapper such as `flatpak run` or `sh -c "exec ..."` judged by the program it starts; Explorer may still open a .zip or .cab, as the folder it is), to a file no program is set to open (or, on Linux, whose type cannot be told from its name), to an app bundle, to an executable file on macOS and Linux (not on FAT, exFAT or NTFS, whose execute bits say nothing), or to nothing. Each symbolic link or junction in the path is read and judged before it is followed, so a local link to a share is refused without the share being contacted. A file: link is judged off the window's thread, refused when its place does not answer within two seconds, and while one judgment is stuck the next on the same mount is refused at once (links elsewhere are judged as ever). A refused link never just does nothing: the pane's strip says why, as for a paste not made ("Not opened: a program or a script", "Not opened: on another machine", "Not opened: no program is set to open this file"). Once asked, the file opens with the very program the question named: on Linux GIO launches that desktop entry, on macOS NSWorkspace opens it with that application (Windows' ShellExecute follows the same association), never a second choice by `xdg-open` or `open`. An OSC 8 link whose text is not its address shows the address, normalized and as the URL parser prints it, as the tooltip while the pointer is over it. The commands answer only the app's own windows (`frontend_log::caller_allowed`). Behind that the engine opens no window (`engine::refuse_new_windows` on Windows; wry's macOS and Linux views open none without a handler), shows no script dialog (on Windows the first refused in each window is logged), and no window leaves the app's page (`engine::guard`'s navigation check). A link in a program's page takes nothing anywhere: the page runtime prevents its click (a frame sent elsewhere is refused by the frame guard, but WebView2 then leaves the frame blank), follows a link within the page (`#part`) by scrolling to it itself (a srcdoc page's base is the app's page, so the engine would navigate), and leaves a `javascript:` link to the page, where it runs in its sandbox; the sandbox refuses a new window's target and a form's submission. What a document does once its program has it open is that program's: an Office file with a remote template, a PDF or HTML page with UNC links, or a folder whose `desktop.ini` names a remote icon (which Explorer fetches with the user's NTLM credentials as it shows the folder) can still reach another machine; the question names the program so the user knows which. A program that reads the mouse also gets the Ctrl+click (planned after the first release: link clicks with mouse-reporting programs). `harness/checks/links.json` checks all of it on every platform.

## Checks

Unit tests: `tests/context-menu.test.ts`, `tests/clipboard.test.ts`, the page runtime's tests, and `engine.rs` (every permission refused).

On Linux, `src-tauri/tests/webkitgtk_keys.rs` (in `cargo test`, so in `scripts/ci-linux.sh`) guards a WebKitGTK view in an offscreen window (nothing shown, no focus taken) and sends it real GDK events through GTK's dispatch: Ctrl+. and Ctrl+; reach the page's text field and open no chooser, the keys after them still reach the field, a right click opens no engine menu, a touchpad pinch leaves the page's scale as it was, and a middle click whose mouseup the page prevents pastes nothing. With `-- --control` it leaves the guard out and the guard's checks fail, as they did before it. It needs a display (WSLg); with none it says SKIPPED and passes, unless `TERMPAPER_REQUIRE_DISPLAY=1`, which `ci-wsl.sh` sets, makes it fail. `tests/primary-selection.test.ts` covers the pane's middle click.

The app self-test's `noBrowserSurface` scene checks these on Windows:
- every window's engine settings, read back;
- a right click on a tab, the tab bar, empty chrome, a Settings input, a pane, line feed content and a canvas page shows only Termpaper's menu or none;
- the reload, find and zoom keys do nothing browser-like;
- terminal keys still arrive in the pane;
- a focused page's clipboard read through the engine's API is refused (a clipboard-read request, refused by the app), with no prompt.

`harness/checks/paste.json` (the dev harness, `--auto-only` on every platform) puts known text on the system clipboard, first from the harness, a program apart from Termpaper (Set-Clipboard, pbcopy, its own GTK clipboard), and chooses the pane menu's Paste; Copy is read back the same way (on the Mac only where the pasteboard would not ask, so no alert shows); then with text Termpaper put there itself: the text reaches the shell through the pane, the engine's clipboard API is never called, nothing is refused and no window opens; Copy writes the system clipboard the same way; a notification and (off the Mac) a location request from the page are denied at once.

DevTools input enters inside the renderer, past the engine's own shortcut handling, so the scene cannot show that the engine would have acted on a real key: the settings check covers that. A real keyboard check is in the sub-project D backlog, with what macOS and Linux still need.
