//! No browser surface (reference/designs/no-browser-surface.md): the web
//! engine under every window shows nothing of its own. On Windows (WebView2)
//! each webview's settings turn off, at the source and for every frame in it
//! (the program's pages too): the engine's context menus and accelerator keys
//! (reload, find, print, save, view source, zoom, caret browsing, history),
//! its zoom and pinch and swipe gestures, the link status bubble, autofill and
//! password prompts, its built-in error and crash pages, its script dialogs
//! (alert, confirm, prompt: none shows, a confirm answers no), and its devtools in
//! release builds. Set once, as each webview is made (`guard`): the settings
//! are the webview's and outlive its navigations, a reload after a renderer
//! crash included, so setting them again at each page load would add nothing.
//! On Linux (WebKitGTK, `linux`) each view's own context menu is refused and
//! GTK's emoji chooser keys (Ctrl+. and Ctrl+;) are unbound. wry and Tauri
//! expose none of the rest for macOS (WKWebView) and Linux; there the app's
//! documents do what they can themselves (src/context-menu.ts, the page
//! runtime), and the rest is in the sub-project D backlog.

/// Each setting, as `name = value` (what `apply` sets, what `read` reports).
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub const SETTINGS: &[(&str, bool)] = &[
    ("AreDefaultContextMenusEnabled", false),
    ("AreBrowserAcceleratorKeysEnabled", false),
    ("IsStatusBarEnabled", false),
    ("IsZoomControlEnabled", false),
    ("IsPinchZoomEnabled", false),
    ("IsSwipeNavigationEnabled", false),
    ("IsGeneralAutofillEnabled", false),
    ("IsPasswordAutosaveEnabled", false),
    ("IsBuiltInErrorPageEnabled", false),
    ("AreDefaultScriptDialogsEnabled", false),
    ("AreDevToolsEnabled", cfg!(debug_assertions)),
];

#[cfg(windows)]
mod win {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings, ICoreWebView2Settings3, ICoreWebView2Settings4,
        ICoreWebView2Settings5, ICoreWebView2Settings6,
    };
    use windows::core::{Interface, BOOL};

    // SAFETY (every unsafe block in this module): WebView2's COM methods, called on the window's
    // main thread (where `with_webview` runs) on interfaces the webview2-com bindings keep alive,
    // with out-parameters that are locals.

    pub fn settings(
        webview: &tauri::webview::PlatformWebview,
    ) -> windows::core::Result<ICoreWebView2Settings> {
        unsafe { webview.controller().CoreWebView2()?.Settings() }
    }

    /// The alpha of the view's default background (`ICoreWebView2Controller2`), or None.
    pub fn background_alpha(webview: &tauri::webview::PlatformWebview) -> Option<u8> {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Controller2, COREWEBVIEW2_COLOR,
        };
        let mut color = COREWEBVIEW2_COLOR::default();
        unsafe {
            webview
                .controller()
                .cast::<ICoreWebView2Controller2>()
                .and_then(|c| c.DefaultBackgroundColor(&mut color))
                .ok()
                .map(|()| color.A)
        }
    }

    /// Sets one setting by name; false if this WebView2 does not have it.
    pub fn set(s: &ICoreWebView2Settings, name: &str, on: bool) -> windows::core::Result<bool> {
        unsafe {
            match name {
                "AreDefaultContextMenusEnabled" => s.SetAreDefaultContextMenusEnabled(on)?,
                "IsStatusBarEnabled" => s.SetIsStatusBarEnabled(on)?,
                "IsZoomControlEnabled" => s.SetIsZoomControlEnabled(on)?,
                "IsBuiltInErrorPageEnabled" => s.SetIsBuiltInErrorPageEnabled(on)?,
                "AreDefaultScriptDialogsEnabled" => s.SetAreDefaultScriptDialogsEnabled(on)?,
                "AreDevToolsEnabled" => s.SetAreDevToolsEnabled(on)?,
                "AreBrowserAcceleratorKeysEnabled" => match s.cast::<ICoreWebView2Settings3>() {
                    Ok(s) => s.SetAreBrowserAcceleratorKeysEnabled(on)?,
                    Err(_) => return Ok(false),
                },
                "IsGeneralAutofillEnabled" | "IsPasswordAutosaveEnabled" => {
                    match s.cast::<ICoreWebView2Settings4>() {
                        Ok(s) if name == "IsGeneralAutofillEnabled" => {
                            s.SetIsGeneralAutofillEnabled(on)?
                        }
                        Ok(s) => s.SetIsPasswordAutosaveEnabled(on)?,
                        Err(_) => return Ok(false),
                    }
                }
                "IsPinchZoomEnabled" => match s.cast::<ICoreWebView2Settings5>() {
                    Ok(s) => s.SetIsPinchZoomEnabled(on)?,
                    Err(_) => return Ok(false),
                },
                "IsSwipeNavigationEnabled" => match s.cast::<ICoreWebView2Settings6>() {
                    Ok(s) => s.SetIsSwipeNavigationEnabled(on)?,
                    Err(_) => return Ok(false),
                },
                _ => return Ok(false),
            }
        }
        Ok(true)
    }

    /// Reads one setting by name; None if this WebView2 does not have it.
    pub fn get(s: &ICoreWebView2Settings, name: &str) -> windows::core::Result<Option<bool>> {
        let mut v = BOOL::default();
        unsafe {
            match name {
                "AreDefaultContextMenusEnabled" => s.AreDefaultContextMenusEnabled(&mut v)?,
                "IsStatusBarEnabled" => s.IsStatusBarEnabled(&mut v)?,
                "IsZoomControlEnabled" => s.IsZoomControlEnabled(&mut v)?,
                "IsBuiltInErrorPageEnabled" => s.IsBuiltInErrorPageEnabled(&mut v)?,
                "AreDefaultScriptDialogsEnabled" => s.AreDefaultScriptDialogsEnabled(&mut v)?,
                "AreDevToolsEnabled" => s.AreDevToolsEnabled(&mut v)?,
                "AreBrowserAcceleratorKeysEnabled" => match s.cast::<ICoreWebView2Settings3>() {
                    Ok(s) => s.AreBrowserAcceleratorKeysEnabled(&mut v)?,
                    Err(_) => return Ok(None),
                },
                "IsGeneralAutofillEnabled" | "IsPasswordAutosaveEnabled" => {
                    match s.cast::<ICoreWebView2Settings4>() {
                        Ok(s) if name == "IsGeneralAutofillEnabled" => {
                            s.IsGeneralAutofillEnabled(&mut v)?
                        }
                        Ok(s) => s.IsPasswordAutosaveEnabled(&mut v)?,
                        Err(_) => return Ok(None),
                    }
                }
                "IsPinchZoomEnabled" => match s.cast::<ICoreWebView2Settings5>() {
                    Ok(s) => s.IsPinchZoomEnabled(&mut v)?,
                    Err(_) => return Ok(None),
                },
                "IsSwipeNavigationEnabled" => match s.cast::<ICoreWebView2Settings6>() {
                    Ok(s) => s.IsSwipeNavigationEnabled(&mut v)?,
                    Err(_) => return Ok(None),
                },
                _ => return Ok(None),
            }
        }
        Ok(Some(v.as_bool()))
    }
}

/// Whether a window may go to `url`: only the app's own pages (and the blank page a webview starts on), and in
/// a debug build its dev server. A file dropped where nothing takes it, a link, or a page's script can send a
/// window anywhere else, which would end its shells and run whatever was there as the app.
///
/// On macOS and Linux the engine asks this for its frames' navigations too, without saying which frame: a
/// program's page loading in its frame (`about:srcdoc`, which no window can go to) is let through. A frame
/// sent anywhere else is refused here as a window would be; one sent to the app's own page is refused by the
/// page's `frame-ancestors 'none'` (and main.ts stays inert in a frame).
pub fn window_url_allowed(url: &tauri::Url, dev: Option<&tauri::Url>) -> bool {
    if matches!(url.as_str(), "about:blank" | "about:srcdoc") {
        return true;
    }
    let host = url.host_str();
    let app = match url.scheme() {
        "tauri" => host == Some("localhost"),
        "http" | "https" => host == Some("tauri.localhost"),
        _ => false,
    };
    app || dev.is_some_and(|d| url.origin() == d.origin())
}

/// Whether a frame in a window may load `url`: only the document it was given (a program's page is a
/// srcdoc, frames start blank). A page navigating itself elsewhere, the app's own pages included, is refused.
/// The window's background page has its own (`background_page::frame_allowed`).
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub fn frame_url_allowed(url: &str) -> bool {
    url == "about:srcdoc" || url == "about:blank"
}

/// The guard every window gets as it is made: its engine settings (as early as Tauri allows: the first
/// navigation has begun by then), frames kept to their documents, and windows kept to the app's pages.
pub fn guard() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("termpaper-guard")
        .on_navigation(|webview, url| {
            let dev = if cfg!(debug_assertions) {
                tauri::Manager::config(webview).build.dev_url.clone()
            } else {
                None
            };
            // macOS and Linux ask this for frames too, without saying which: a frame going to its
            // window's background page (a window's own page that is not the app's is put back as it
            // starts: lib.rs, `keep_app_page`). Windows asks it for the window alone (frames go through
            // `keep_frames`), which only ever goes to the app's pages.
            let allowed = window_url_allowed(url, dev.as_ref())
                || (!cfg!(windows)
                    && crate::background_page::frame_allowed(webview.label(), url.as_str()));
            if !allowed {
                crate::applog::warn(&format!(
                    "window {}: a navigation away from the app was refused",
                    webview.label()
                ));
            }
            allowed
        })
        .on_webview_ready(|webview| {
            apply(&webview);
            keep_frames(&webview);
            refuse_new_windows(&webview);
            refuse_script_dialogs(&webview);
        })
        // In every frame, before its own scripts: no WebRTC in a background page with network access off or
        // in a program's page (background_page.rs `rtc_off_script`), where no policy reaches it.
        .js_init_script_on_all_frames(crate::background_page::rtc_off_script())
        .build()
}

/// What the engine is told when a document asks it for a permission (`tauri::Builder::on_permission_request`,
/// for every webview of the app, and so every frame in it, the programs' pages included). Termpaper's own
/// code asks for none (the clipboard is read and written through `clipboard.rs`), so every request is refused
/// and the engine shows no prompt: clipboard reads, notifications, geolocation, camera, microphone, screen
/// capture, MIDI, sensors, local fonts, window management, pointer lock, file access, downloads. Autoplay
/// alone is the engine's own policy (the window's `--autoplay-policy`), which asks no one.
pub fn permission(kind: tauri::webview::PermissionKind) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        PermissionKind::Autoplay => PermissionResponse::Default,
        _ => PermissionResponse::Deny,
    }
}

/// The permission requests refused, by window and kind, with how many times each: one entry per pair, so
/// a document asking in a loop grows neither this nor the log (only the first of each pair is logged).
static REFUSED_PERMISSIONS: std::sync::Mutex<Vec<(String, String, u64)>> =
    std::sync::Mutex::new(Vec::new());

/// Counts a refusal of `kind` to `window`; whether it is the first of that pair.
fn count_refusal(refused: &mut Vec<(String, String, u64)>, window: &str, kind: &str) -> bool {
    match refused
        .iter_mut()
        .find(|(w, k, _)| w == window && k == kind)
    {
        Some((_, _, n)) => {
            *n += 1;
            false
        }
        None => {
            refused.push((window.to_string(), kind.to_string(), 1));
            true
        }
    }
}

/// The app's answer to a permission request from `webview` (`permission`); a refusal is counted, and the
/// first of each window's kind logged.
pub fn on_permission_request(
    webview: tauri::Webview,
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    let response = permission(kind);
    if response == tauri::webview::PermissionResponse::Deny {
        let first = count_refusal(
            &mut REFUSED_PERMISSIONS
                .lock()
                .unwrap_or_else(crate::applog::recovered),
            webview.label(),
            &kind.to_string(),
        );
        if first {
            crate::applog::warn(&format!(
                "window {}: a {kind} permission request was refused (and any more of them, unlogged)",
                webview.label()
            ));
        }
    }
    response
}

/// The permission requests refused so far, as `[{ window, kind, times }]`, in the order each was first.
#[cfg_attr(not(any(windows, feature = "dev-harness")), allow(dead_code))] // read's (Windows), the dev harness's
pub fn refused_permissions() -> serde_json::Value {
    let refused = REFUSED_PERMISSIONS
        .lock()
        .unwrap_or_else(crate::applog::recovered);
    serde_json::Value::Array(
        refused
            .iter()
            .map(|(window, kind, times)| {
                serde_json::json!({ "kind": kind, "times": times, "window": window })
            })
            .collect(),
    )
}

/// New windows the engine itself would open (window.open, a link with a target), refused so far.
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub static REFUSED_NEW_WINDOWS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The engine opens no window of its own (window.open from any document, a link's target): every request
/// is handled with no window, so the opener gets null. The app opens its windows itself, through Tauri.
fn refuse_new_windows(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        use webview2_com::NewWindowRequestedEventHandler;
        let label = webview.label().to_string();
        let label_err = label.clone();
        // SAFETY (the blocks below): WebView2's COM methods on the main thread, where `with_webview`
        // and the handler run; the handler is kept by the webview it is added to.
        let sent = webview.with_webview(move |platform| {
            let result = unsafe { platform.controller().CoreWebView2() }.and_then(|core| {
                let handler = NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    unsafe { args.SetHandled(true)? };
                    REFUSED_NEW_WINDOWS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    crate::applog::warn(&format!(
                        "window {label}: a new window the engine would open was refused"
                    ));
                    Ok(())
                }));
                let mut token = 0i64;
                unsafe { core.add_NewWindowRequested(&handler, &mut token) }
            });
            if let Err(e) = result {
                crate::applog::error(&format!("new windows are not refused: {e}"));
            }
        });
        if let Err(e) = sent {
            crate::applog::error(&format!(
                "window {label_err}: new windows are not refused: {e}"
            ));
        }
    }
    #[cfg(not(windows))]
    let _ = webview;
}

/// No script dialog of the engine's shows (`AreDefaultScriptDialogsEnabled` is off): each one asked for
/// (alert, confirm, prompt, the leave-page question) comes here, is answered with nothing (a confirm is
/// false), and the first in each window is logged, so a WebView2 that one day shows one unanswered would
/// still be seen in the log.
fn refuse_script_dialogs(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        use webview2_com::ScriptDialogOpeningEventHandler;
        let label = webview.label().to_string();
        let label_err = label.clone();
        // SAFETY (the blocks below): WebView2's COM methods on the main thread, where `with_webview`
        // and the handler run; the handler is kept by the webview it is added to.
        let sent = webview.with_webview(move |platform| {
            let result = unsafe { platform.controller().CoreWebView2() }.and_then(|core| {
                let logged = std::sync::atomic::AtomicBool::new(false);
                let handler = ScriptDialogOpeningEventHandler::create(Box::new(move |_, _| {
                    if !logged.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        crate::applog::warn(&format!(
                            "window {label}: a script dialog of the engine's was refused (and any more of them, unlogged)"
                        ));
                    }
                    Ok(())
                }));
                let mut token = 0i64;
                unsafe { core.add_ScriptDialogOpening(&handler, &mut token) }
            });
            if let Err(e) = result {
                crate::applog::error(&format!("script dialogs are not watched: {e}"));
            }
        });
        if let Err(e) = sent {
            crate::applog::error(&format!(
                "window {label_err}: script dialogs are not watched: {e}"
            ));
        }
    }
    #[cfg(not(windows))]
    let _ = webview;
}

/// Refuses every frame navigation but to a frame's own document (`frame_url_allowed`).
fn keep_frames(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        use webview2_com::NavigationStartingEventHandler;
        let label = webview.label().to_string();
        let label_err = label.clone();
        // SAFETY (the blocks below): WebView2's COM methods on the main thread, where `with_webview`
        // and the handler run; the handler is kept by the webview it is added to, and `uri` is taken
        // (and freed) by `take_pwstr`.
        let sent = webview.with_webview(move |platform| {
            let result = unsafe { platform.controller().CoreWebView2() }.and_then(|core| {
                let handler = NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut uri = windows::core::PWSTR::null();
                    unsafe { args.Uri(&mut uri)? };
                    let uri = webview2_com::take_pwstr(uri);
                    if !frame_url_allowed(&uri)
                        && !crate::background_page::frame_allowed(&label, &uri)
                    {
                        unsafe { args.SetCancel(true)? };
                        crate::applog::warn(&format!(
                            "window {label}: a frame's navigation away from its page was refused"
                        ));
                    }
                    Ok(())
                }));
                let mut token = 0i64;
                unsafe { core.add_FrameNavigationStarting(&handler, &mut token) }
            });
            if let Err(e) = result {
                crate::applog::error(&format!("frames are not kept to their pages: {e}"));
            }
        });
        if let Err(e) = sent {
            crate::applog::error(&format!(
                "window {label_err}: frames are not kept to their pages: {e}"
            ));
        }
    }
    #[cfg(not(windows))]
    let _ = webview;
}

/// Turns the engine's own surface off for `webview` (every setting of SETTINGS).
pub fn apply(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        let label = webview.label().to_string();
        let label_err = label.clone();
        let sent = webview.with_webview(move |platform| {
            // The user's own copy and paste keys in this window, for a program's page that asks (clipboard.rs).
            crate::clipboard::watch_keys(&platform, label.clone());
            let result = win::settings(&platform).and_then(|s| {
                let mut missing = Vec::new();
                for (name, on) in SETTINGS {
                    if !win::set(&s, name, *on)? {
                        missing.push(*name);
                    }
                }
                Ok(missing)
            });
            match result {
                Ok(missing) if missing.is_empty() => {}
                Ok(missing) => crate::applog::warn(&format!(
                    "window {label}: this WebView2 has no setting {}",
                    missing.join(", ")
                )),
                Err(e) => crate::applog::error(&format!(
                    "window {label}: the engine's settings were not set: {e}"
                )),
            }
        });
        if let Err(e) = sent {
            crate::applog::error(&format!(
                "window {label_err}: the engine's settings were not set: {e}"
            ));
        }
    }
    #[cfg(target_os = "macos")]
    {
        let label = webview.label().to_string();
        if let Err(e) = webview.with_webview(|platform| {
            mac::network_off(platform.inner());
        }) {
            crate::applog::warn(&format!(
                "window {label}: WebRTC and DNS prefetching were not turned off: {e}"
            ));
        }
    }
    #[cfg(target_os = "linux")]
    {
        let label = webview.label().to_string();
        let keys_label = label.clone();
        if let Err(e) = webview.with_webview(move |platform| {
            linux::guard(&platform.inner());
            // The user's own copy and paste keys in this window, for a program's page that asks (clipboard.rs).
            crate::clipboard::watch_keys(&platform.inner(), keys_label);
            // The system's frame has its border outside the page: no band in it to hold presses from.
            if !crate::frame::system() {
                crate::scrollbar::hold_band_presses(&platform.inner());
            }
        }) {
            crate::applog::warn(&format!(
                "window {label}: the engine's keys and menu were not turned off: {e}"
            ));
        }
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    let _ = webview;
}

/// macOS (WKWebView): WebRTC and DNS prefetching off in every window, through WebKit's own preferences
/// (private: `_peerConnectionEnabled`, `_dnsPrefetchingEnabled`, each set only where this macOS has it). No
/// page of Termpaper's uses either; a background page with network access off must not (background_page.rs).
#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel};

    pub fn network_off(webview: *mut std::ffi::c_void) {
        let wk = webview as *mut AnyObject;
        if wk.is_null() {
            return;
        }
        // SAFETY: `wk` is the window's live WKWebView (wry's), messaged on the main thread; each
        // private selector is sent only where the object says it responds to it.
        unsafe {
            let config: Option<Retained<AnyObject>> = msg_send![&*wk, configuration];
            let Some(config) = config else { return };
            let prefs: Option<Retained<AnyObject>> = msg_send![&*config, preferences];
            let Some(prefs) = prefs else { return };
            let responds =
                |s: objc2::runtime::Sel| -> bool { msg_send![&*prefs, respondsToSelector: s] };
            if responds(sel!(_setPeerConnectionEnabled:)) {
                let _: () = msg_send![&*prefs, _setPeerConnectionEnabled: Bool::NO];
            } else {
                crate::applog::warn("WKPreferences has no _peerConnectionEnabled on this macOS");
            }
            if responds(sel!(_setDNSPrefetchingEnabled:)) {
                let _: () = msg_send![&*prefs, _setDNSPrefetchingEnabled: Bool::NO];
            } else {
                crate::applog::warn("WKPreferences has no _dnsPrefetchingEnabled on this macOS");
            }
        }
    }
}

/// Linux (WebKitGTK): what WebKitGTK does of its own that WebView2's settings turn off on Windows.
/// Checked with real GDK events by tests/webkitgtk_keys.rs.
#[cfg(target_os = "linux")]
pub mod linux {
    use gtk::gdk;
    use webkit2gtk::WebViewExt;

    /// The keys taken out of WebKitGTK's editing key bindings, with Control: those that open GTK's
    /// emoji chooser over a text field (xterm's helper textarea included), where the keys after them
    /// would go. WebKitGTK reads a text field's key bindings from a GtkTextView of its own (its
    /// KeyBindingTranslator), so they are GtkTextView's: with these gone, Ctrl+. and Ctrl+; are
    /// ordinary keys, which xterm sends on as on Windows and macOS. GtkTextView's other bindings are
    /// the text field's own editing (moves, deletes, select all, cut, copy, paste, Insert's
    /// overwrite): a pane's keys are xterm's first, and it prevents what it sends.
    pub const UNBOUND_CTRL_KEYS: &[(&str, u32)] = &[
        ("period", gdk::ffi::GDK_KEY_period as u32),
        ("semicolon", gdk::ffi::GDK_KEY_semicolon as u32),
    ];

    /// Takes UNBOUND_CTRL_KEYS out of GtkTextView's class bindings, once (the GTK main thread's).
    fn unbind_keys() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        // SAFETY: GTK's own C calls on the main thread; the class is referenced, never released, so the
        // binding set it owns stays valid.
        ONCE.call_once(|| unsafe {
            // Referenced for good: the class's bindings are made in its class_init, so it must have run.
            let class =
                gtk::glib::gobject_ffi::g_type_class_ref(gtk::ffi::gtk_text_view_get_type());
            let set = gtk::ffi::gtk_binding_set_by_class(class);
            for (_, keyval) in UNBOUND_CTRL_KEYS {
                gtk::ffi::gtk_binding_entry_remove(set, *keyval, gdk::ffi::GDK_CONTROL_MASK);
            }
        });
    }

    /// The guard for one view, on the GTK main thread: the emoji keys unbound, and the engine's
    /// context menu (Back, Reload, Inspect, Insert Emoji, ...) never shown, wherever a right click or
    /// the menu key lands (the app's own menus are drawn by its documents, which take the event first).
    pub fn guard(webview: &webkit2gtk::WebView) {
        unbind_keys();
        // No WebRTC and no DNS prefetching (WebKitGTK's WebRTC is off by default; said so anyway): no page
        // of Termpaper's uses either, and a background page with network access off must not.
        {
            use webkit2gtk::{SettingsExt, WebViewExt};
            if let Some(settings) = WebViewExt::settings(webview) {
                settings.set_enable_webrtc(false);
                #[allow(deprecated)]
                settings.set_enable_dns_prefetching(false);
            }
        }
        let_go_when_destroyed(webview);
        #[cfg(feature = "dev-harness")]
        count_views(webview);
        webview.connect_context_menu(|_, _, _, _| true);
        // No script dialog of the engine's (alert, confirm, prompt, before-unload): handled, none shows,
        // and a confirm answers no. Termpaper asks its questions in its own dialogs (src/link-confirm.ts).
        webview.connect_script_dialog(|_, _| true);
        // A touchpad pinch would zoom the page (WebKitGTK's own gesture): it goes no further than
        // here. Ctrl+wheel and the zoom keys are the app documents' (src/context-menu.ts).
        gtk::prelude::WidgetExt::connect_event(webview, |_, event| {
            if event.event_type() == gdk::EventType::TouchpadPinch {
                gtk::glib::Propagation::Stop
            } else {
                gtk::glib::Propagation::Proceed
            }
        });
    }

    /// Dev harness only: views made and views finalized, logged as each goes (a leak hunt counts a closed
    /// window's view still alive in the main process: heaptrack showed WebKitWebViews made by wry's
    /// WebViewBuilder kept, +0.7 MB in 28 minutes of the soak).
    #[cfg(feature = "dev-harness")]
    fn count_views(webview: &webkit2gtk::WebView) {
        use gtk::glib::object::ObjectType;
        use std::sync::atomic::{AtomicU64, Ordering};
        static MADE: AtomicU64 = AtomicU64::new(0);
        static FREED: AtomicU64 = AtomicU64::new(0);
        unsafe extern "C" fn freed(
            _: *mut std::ffi::c_void,
            _: *mut gtk::glib::gobject_ffi::GObject,
        ) {
            let freed = FREED.fetch_add(1, Ordering::SeqCst) + 1;
            crate::applog::info(&format!(
                "dev harness: a view finalized ({freed} of {} made)",
                MADE.load(Ordering::SeqCst)
            ));
        }
        MADE.fetch_add(1, Ordering::SeqCst);
        // SAFETY: a live GObject; `freed` takes no data and touches only atomics and the log.
        unsafe {
            gtk::glib::gobject_ffi::g_object_weak_ref(
                webview.as_ptr().cast(),
                Some(freed),
                std::ptr::null_mut(),
            )
        };
    }

    /// The view let go when it is destroyed (its window closed): its user content manager's handlers
    /// are taken off. wry's IPC handler, connected on the manager the view owns, holds the view itself
    /// (wry 0.54 and 0.57, webkitgtk/mod.rs `attach_ipc_handler`), so a closed window's view was never
    /// finalized: the main process kept each one's page and the 4 KB of shared memory the network
    /// process gave it (one `/memfd:WebKitSharedMemory` per window ever opened, the 1-hour soak of
    /// 2026-11-12, and its idle CPU with them). Checked by tests/webkitgtk_close.rs.
    pub fn let_go_when_destroyed(webview: &webkit2gtk::WebView) {
        use gtk::glib::object::ObjectType;
        use gtk::prelude::WidgetExt;
        webview.connect_destroy(|view| {
            if let Some(manager) = view.user_content_manager() {
                // SAFETY: a live GObject, held by `manager` for the call.
                unsafe {
                    gtk::glib::gobject_ffi::g_signal_handlers_destroy(manager.as_ptr().cast())
                };
            }
        });
    }
}

/// Why a call on a window's webview, run on its main thread, failed. Its text is what the window is
/// told.
#[derive(Debug, thiserror::Error)]
#[cfg_attr(not(windows), allow(dead_code))] // made by the WebView2 calls
pub enum WebviewError {
    /// WebView2's own error.
    #[error("{0}")]
    Platform(String),
    /// The window's (gone, or not yet made), or the blocking thread lost.
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    #[error("the webview did not answer")]
    NoAnswer,
}

impl From<WebviewError> for String {
    fn from(e: WebviewError) -> Self {
        e.to_string()
    }
}

/// Each setting's value now, by name (null where this WebView2 lacks it); for the self-test.
pub async fn read(window: &tauri::WebviewWindow) -> Result<serde_json::Value, WebviewError> {
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        window.with_webview(move |platform| {
            let read = win::settings(&platform).map(|s| {
                let mut map = SETTINGS
                    .iter()
                    .map(|(name, _)| {
                        (
                            name.to_string(),
                            serde_json::json!(win::get(&s, name).ok().flatten()),
                        )
                    })
                    .collect::<serde_json::Map<_, _>>();
                // The view's own background's alpha: 0 in a transparent window, where the system's
                // frame shows through the page's transparent parts.
                map.insert(
                    "defaultBackgroundAlpha".into(),
                    serde_json::json!(win::background_alpha(&platform)),
                );
                map
            });
            // The reader may have given up (NoAnswer); nothing then waits for this.
            let _ = tx.send(read.map_err(|e| WebviewError::Platform(e.to_string())));
        })?;
        let map = tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(2))
        })
        .await?
        .map_err(|_| WebviewError::NoAnswer)??;
        let mut map = map;
        map.insert(
            "refusedNewWindows".into(),
            serde_json::json!(REFUSED_NEW_WINDOWS.load(std::sync::atomic::Ordering::SeqCst)),
        );
        map.insert("refusedPermissions".into(), refused_permissions());
        Ok(serde_json::Value::Object(map))
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(serde_json::Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_engine_surface_is_off_and_devtools_only_in_debug_builds() {
        for name in [
            "AreDefaultContextMenusEnabled",
            "AreBrowserAcceleratorKeysEnabled",
            "IsStatusBarEnabled",
            "IsZoomControlEnabled",
            "IsPinchZoomEnabled",
            "IsSwipeNavigationEnabled",
            "IsGeneralAutofillEnabled",
            "IsPasswordAutosaveEnabled",
            "IsBuiltInErrorPageEnabled",
            "AreDefaultScriptDialogsEnabled",
        ] {
            assert_eq!(
                SETTINGS.iter().find(|(n, _)| *n == name).map(|(_, v)| *v),
                Some(false),
                "{name}"
            );
        }
        assert_eq!(
            SETTINGS
                .iter()
                .find(|(n, _)| *n == "AreDevToolsEnabled")
                .map(|(_, v)| *v),
            Some(cfg!(debug_assertions))
        );
    }

    fn url(s: &str) -> tauri::Url {
        tauri::Url::parse(s).unwrap()
    }

    #[test]
    fn a_window_goes_only_to_the_apps_own_pages() {
        for ok in [
            "http://tauri.localhost/index.html",
            "http://tauri.localhost/index.html?shell=cmd.exe",
            "https://tauri.localhost/",
            "tauri://localhost/index.html",
            "about:blank",
            // A program's page loading in its frame: macOS and Linux bring frames' navigations here too.
            "about:srcdoc",
        ] {
            assert!(window_url_allowed(&url(ok), None), "{ok}");
        }
        for bad in [
            "file:///C:/Users/x/dropped.html",
            "https://example.com/",
            "http://localhost:5173/",
            "data:text/html,hi",
            "http://tauri.localhost.evil.com/",
            "javascript:alert(1)",
            "about:srcdoc?x",
            "blob:tauri://localhost/0b1c",
            // A background page (background_page.rs): a frame's, never the window's own.
            "http://tpbg.localhost/x0123/index.html",
            "tpbg://localhost/x0123/index.html",
        ] {
            assert!(!window_url_allowed(&url(bad), None), "{bad}");
        }
        // A debug build's dev server, when there is one.
        assert!(window_url_allowed(
            &url("http://localhost:5173/index.html"),
            Some(&url("http://localhost:5173"))
        ));
        assert!(!window_url_allowed(
            &url("http://localhost:5174/"),
            Some(&url("http://localhost:5173"))
        ));
    }

    #[test]
    fn every_permission_is_refused_but_autoplay_which_asks_no_one() {
        use tauri::webview::{PermissionKind, PermissionResponse};
        for kind in [
            PermissionKind::ClipboardRead,
            PermissionKind::Notifications,
            PermissionKind::Geolocation,
            PermissionKind::Microphone,
            PermissionKind::Camera,
            PermissionKind::DisplayCapture,
            PermissionKind::Midi,
            PermissionKind::Sensors,
            PermissionKind::MediaKeySystemAccess,
            PermissionKind::LocalFonts,
            PermissionKind::WindowManagement,
            PermissionKind::PointerLock,
            PermissionKind::AutomaticDownloads,
            PermissionKind::FileSystemAccess,
            PermissionKind::Other,
        ] {
            assert_eq!(permission(kind), PermissionResponse::Deny, "{kind}");
        }
        assert_eq!(
            permission(PermissionKind::Autoplay),
            PermissionResponse::Default
        );
    }

    #[test]
    fn a_refusal_is_counted_once_per_window_and_kind() {
        let mut refused = Vec::new();
        assert!(count_refusal(&mut refused, "main", "notifications"));
        assert!(!count_refusal(&mut refused, "main", "notifications"));
        assert!(count_refusal(&mut refused, "main", "geolocation"));
        assert!(count_refusal(&mut refused, "w2", "notifications"));
        for _ in 0..1000 {
            count_refusal(&mut refused, "main", "notifications");
        }
        assert_eq!(
            refused,
            vec![
                ("main".into(), "notifications".into(), 1002),
                ("main".into(), "geolocation".into(), 1),
                ("w2".into(), "notifications".into(), 1),
            ]
        );
    }

    #[test]
    fn a_frame_stays_the_document_it_was_given() {
        assert!(frame_url_allowed("about:srcdoc"));
        assert!(frame_url_allowed("about:blank"));
        for bad in [
            "http://tauri.localhost/index.html?shell=cmd.exe",
            "data:text/html,x",
            "file:///C:/x",
            "https://example.com/",
            "blob:http://tauri.localhost/1",
        ] {
            assert!(!frame_url_allowed(bad), "{bad}");
        }
    }
}
