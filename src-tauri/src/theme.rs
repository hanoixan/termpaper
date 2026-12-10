//! Settings' Theme (src/settings.ts `theme`): System (the default), Light or Dark, and the mode it
//! resolves to, light or dark, which the frontend takes with the platform's chrome colors
//! (`window_platform`, then each `chrome::EVENT`) and puts on its root (`data-theme`, src/theme.ts).
//!
//! Light and Dark are as set. System is the platform's own mode (`os_dark`): Windows' "app mode"
//! (`AppsUseLightTheme`), macOS's effective appearance, the freedesktop color scheme on Linux (the
//! desktop portal's `org.freedesktop.appearance` `color-scheme`), GTK's dark preference where no portal
//! says, as the desktop set it: read once at start (`init`), before any window is given a theme, because
//! tao's `set_theme` writes that same GTK setting (`gtk-application-prefer-dark-theme`), so read later it
//! would be the app's own forced mode, not the desktop's. Never the webview's `prefers-color-scheme`. A
//! mode the platform does not say is dark.
//!
//! Under Light or Dark the windows are given that theme (`apply`: tao's `set_theme`), so the native frame
//! and menus match it; under System they follow the platform as before. The setting is read from
//! settings.json once, before the first window (`init`), so its first paint is in the mode, and is
//! changed live by the frontend (`set_theme_setting`).

/// The setting, as settings.json has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Setting {
    /// The platform's mode (the default).
    #[default]
    System,
    Light,
    Dark,
}

/// A mode: what the page and the chrome are drawn in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Light,
    Dark,
}

impl Setting {
    /// "light" or "dark" (any case); anything else, System.
    pub fn from_name(name: &str) -> Setting {
        match name.to_ascii_lowercase().as_str() {
            "light" => Setting::Light,
            "dark" => Setting::Dark,
            _ => Setting::System,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Setting::System => "system",
            Setting::Light => "light",
            Setting::Dark => "dark",
        }
    }

    /// The mode it forces, None under System.
    pub fn forced(self) -> Option<Mode> {
        match self {
            Setting::System => None,
            Setting::Light => Some(Mode::Light),
            Setting::Dark => Some(Mode::Dark),
        }
    }
}

impl Mode {
    /// As the frontend takes it: "light" or "dark".
    pub fn name(self) -> &'static str {
        match self {
            Mode::Light => "light",
            Mode::Dark => "dark",
        }
    }

    pub fn tauri(self) -> tauri::Theme {
        match self {
            Mode::Light => tauri::Theme::Light,
            Mode::Dark => tauri::Theme::Dark,
        }
    }
}

/// The mode for `setting`, the platform's being dark or not (`os_dark`): Light and Dark as set; System
/// the platform's, dark where it does not say.
pub fn resolve(setting: Setting, os_dark: Option<bool>) -> Mode {
    match setting.forced() {
        Some(mode) => mode,
        None if os_dark == Some(false) => Mode::Light,
        None => Mode::Dark,
    }
}

/// The setting in settings.json's text (`theme`): System where it is absent, unreadable or unknown.
pub fn from_settings(json: &str) -> Setting {
    let json = json.strip_prefix('\u{feff}').unwrap_or(json);
    serde_json::from_str::<serde_json::Value>(json)
        .ok()
        .and_then(|v| {
            v.get("theme")
                .and_then(|t| t.as_str())
                .map(Setting::from_name)
        })
        .unwrap_or_default()
}

/// Windows' app mode is dark: `AppsUseLightTheme` 0. Absent, light (Windows' default, as the title bar's
/// color takes it: chrome.rs `windows_colors`).
#[cfg(any(windows, test))]
pub fn windows_dark(apps_light: Option<u32>) -> Option<bool> {
    Some(apps_light == Some(0))
}

/// macOS's appearance is dark: its name (`NSAppearanceNameDarkAqua`, and the high-contrast and vibrant
/// dark ones) says Dark. None where there is no appearance.
#[cfg(any(target_os = "macos", test))]
pub fn mac_dark(appearance: Option<&str>) -> Option<bool> {
    appearance.map(|name| name.contains("Dark"))
}

/// The freedesktop color scheme's (the portal's `color-scheme`: 1 prefers dark, 2 prefers light, 0 no
/// preference), else GTK's dark preference.
#[cfg(any(target_os = "linux", test))]
pub fn linux_dark(portal: Option<u32>, gtk_prefers_dark: Option<bool>) -> Option<bool> {
    match portal {
        Some(1) => Some(true),
        Some(2) => Some(false),
        _ => gtk_prefers_dark,
    }
}

/// GTK's dark preference as the desktop set it: the one read at start (`init`), before any window was
/// given a theme; else, not read yet, the live one.
#[cfg(any(target_os = "linux", test))]
pub fn desktop_gtk_dark(at_start: Option<Option<bool>>, live: Option<bool>) -> Option<bool> {
    at_start.unwrap_or(live)
}

/// GTK's dark preference at start (`init`), before tao's `set_theme` (theme.rs `apply`) could write it.
#[cfg(target_os = "linux")]
static GTK_DARK_AT_START: std::sync::OnceLock<Option<bool>> = std::sync::OnceLock::new();

/// GTK's dark preference now, which tao's `set_theme` writes (the app's forced mode once one was set).
#[cfg(target_os = "linux")]
fn gtk_prefers_dark_now() -> Option<bool> {
    gtk::Settings::default().map(|s| {
        use gtk::prelude::GtkSettingsExt;
        s.is_gtk_application_prefer_dark_theme()
    })
}

/// The setting in use: settings.json's at start (`init`), then the frontend's (`set_theme_setting`).
static SETTING: std::sync::Mutex<Setting> = std::sync::Mutex::new(Setting::System);

pub fn setting() -> Setting {
    *crate::session::lock(&SETTING)
}

/// Takes `setting`; whether that is a change.
fn store(setting: Setting) -> bool {
    let mut now = crate::session::lock(&SETTING);
    let changed = *now != setting;
    *now = setting;
    changed
}

/// Reads the setting from settings.json, before the first window.
pub fn init(app: &tauri::AppHandle) {
    let setting = crate::config::read_settings(app.clone())
        .map(|text| from_settings(&text))
        .unwrap_or_default();
    store(setting);
    // The desktop's own GTK dark preference, before the first window is given a theme (`apply`).
    #[cfg(target_os = "linux")]
    // Set once a run: a second `init` keeps the first reading.
    let _ = GTK_DARK_AT_START.set(gtk_prefers_dark_now());
    crate::applog::info(&format!("theme: {} at start", setting.name()));
}

/// The mode in use: the setting's, under System the platform's. Where the platform is read, on the main
/// thread (AppKit's and GTK's are read there); Windows' anywhere.
pub fn mode() -> Mode {
    let setting = setting();
    match setting.forced() {
        Some(mode) => mode,
        None => resolve(setting, os_dark()),
    }
}

/// The platform's own mode, whatever the setting.
#[cfg(target_os = "linux")]
pub fn os_mode() -> Mode {
    resolve(Setting::System, os_dark())
}

/// Whether the platform's mode is dark, where it says.
pub fn os_dark() -> Option<bool> {
    #[cfg(windows)]
    {
        windows_dark(crate::chrome::windows_apps_light())
    }
    #[cfg(target_os = "macos")]
    {
        mac_dark(mac_appearance().as_deref())
    }
    #[cfg(target_os = "linux")]
    {
        // Not GTK's live preference: once a mode is forced, tao's `set_theme` has written it (`apply`).
        linux_dark(
            portal_color_scheme(),
            desktop_gtk_dark(GTK_DARK_AT_START.get().copied(), gtk_prefers_dark_now()),
        )
    }
}

/// The app's effective appearance's name (NSApp's: the system's while the app sets none, under System).
#[cfg(target_os = "macos")]
fn mac_appearance() -> Option<String> {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    // SAFETY: on the main thread (the callers'); each object is checked non-null before a message is
    // sent to it, and UTF8String's buffer is copied out while `name` lives.
    unsafe {
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        if app.is_null() {
            return None;
        }
        let appearance: *mut AnyObject = msg_send![app, effectiveAppearance];
        if appearance.is_null() {
            return None;
        }
        let name: *mut AnyObject = msg_send![appearance, name];
        if name.is_null() {
            return None;
        }
        let utf8: *const std::ffi::c_char = msg_send![name, UTF8String];
        (!utf8.is_null()).then(|| {
            std::ffi::CStr::from_ptr(utf8)
                .to_string_lossy()
                .into_owned()
        })
    }
}

/// The desktop portal's color scheme (`org.freedesktop.appearance` `color-scheme`), where a portal
/// answers: `ReadOne`, else the older `Read` (which wraps the value once more). None with no session bus
/// (sessionbus.rs gives GLib one that fails at once), or no portal.
#[cfg(target_os = "linux")]
fn portal_color_scheme() -> Option<u32> {
    use gtk::gio;
    use gtk::glib::ToVariant;
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
    let read = |method: &str| {
        bus.call_sync(
            Some("org.freedesktop.portal.Desktop"),
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.portal.Settings",
            method,
            Some(&("org.freedesktop.appearance", "color-scheme").to_variant()),
            None,
            gio::DBusCallFlags::NONE,
            500,
            gio::Cancellable::NONE,
        )
        .ok()
    };
    let reply = read("ReadOne").or_else(|| read("Read"))?;
    unwrap_u32(&reply)
}

/// The number in a reply: in a tuple, in a variant, in a variant again.
#[cfg(target_os = "linux")]
fn unwrap_u32(v: &gtk::glib::Variant) -> Option<u32> {
    if let Some(n) = v.get::<u32>() {
        return Some(n);
    }
    if let Some(inner) = v.as_variant() {
        return unwrap_u32(&inner);
    }
    if v.is_container() && v.n_children() == 1 {
        return unwrap_u32(&v.child_value(0));
    }
    None
}

/// Calls `changed` on GTK's thread each time the portal says a setting changed (its `SettingChanged`
/// signal): the color scheme among them. Nothing where there is no session bus.
#[cfg(target_os = "linux")]
pub fn watch_portal(changed: impl Fn() + 'static) {
    use gtk::gio;
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        return;
    };
    // The subscription's id is not kept: it is never unsubscribed.
    let _ = bus.signal_subscribe(
        Some("org.freedesktop.portal.Desktop"),
        Some("org.freedesktop.portal.Settings"),
        Some("SettingChanged"),
        Some("/org/freedesktop/portal/desktop"),
        Some("org.freedesktop.appearance"),
        gio::DBusSignalFlags::NONE,
        move |_, _, _, _, _, _| changed(),
    );
    // The subscription lives as long as the connection: the app's.
    std::mem::forget(bus);
}

/// Gives `window` the setting's theme: Light's or Dark's (tao's `set_theme`: the native frame, its menus
/// and the webview's own color scheme), or under System the platform's again. A window that never had
/// one forced is left as it is under System (`changed` false: a new window), so on Linux GTK keeps the
/// dark preference tao took from the portal.
pub fn apply(window: &tauri::WebviewWindow, changed: bool) {
    let forced = setting().forced();
    if forced.is_none() && !changed {
        return;
    }
    // GTK has no "follow the system": tao's None is light there. The platform's mode, as read.
    #[cfg(target_os = "linux")]
    let theme = Some(forced.unwrap_or_else(os_mode).tauri());
    #[cfg(not(target_os = "linux"))]
    let theme = forced.map(Mode::tauri);
    if let Err(e) = window.set_theme(theme) {
        crate::applog::warn(&format!("theme: {} not set: {e}", window.label()));
    }
    // tao writes GTK's dark preference later, from its event loop: written now as well, so the chrome
    // colors read right after (`set_theme_setting`, chrome.rs) are drawn in the new mode's GTK theme.
    #[cfg(target_os = "linux")]
    if let (Some(theme), Some(settings)) = (theme, gtk::Settings::default()) {
        use gtk::prelude::GtkSettingsExt;
        let dark = theme == tauri::Theme::Dark;
        if settings.is_gtk_application_prefer_dark_theme() != dark {
            settings.set_gtk_application_prefer_dark_theme(dark);
        }
    }
}

/// Settings' Theme changed (src/settings.ts): taken, each window given its theme (`apply`), then told
/// its mode and chrome colors (`chrome::state`; each its own: macOS's are the window's appearance's).
/// The same setting again (every window says it as it reads settings.json) changes nothing. On the main
/// thread, where AppKit and GTK are.
#[tauri::command]
pub fn set_theme_setting(app: tauri::AppHandle, theme: String) {
    use tauri::{Emitter, Manager};
    let setting = Setting::from_name(&theme);
    if !store(setting) {
        return;
    }
    crate::applog::info(&format!("theme: {}", setting.name()));
    let windows = app.webview_windows();
    for window in windows.values() {
        apply(window, true);
    }
    for window in windows.values() {
        if let Err(e) = window.emit_to(
            window.label(),
            crate::chrome::EVENT,
            crate::chrome::state(window),
        ) {
            crate::applog::warn(&format!("theme: {} not told: {e}", window.label()));
        }
    }
    #[cfg(windows)]
    crate::frame::title_row_changed(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn light_and_dark_are_as_set_and_system_is_the_platforms_dark_where_unknown() {
        for os in [Some(true), Some(false), None] {
            assert_eq!(resolve(Setting::Light, os), Mode::Light);
            assert_eq!(resolve(Setting::Dark, os), Mode::Dark);
        }
        assert_eq!(resolve(Setting::System, Some(true)), Mode::Dark);
        assert_eq!(resolve(Setting::System, Some(false)), Mode::Light);
        assert_eq!(resolve(Setting::System, None), Mode::Dark);
    }

    #[test]
    fn system_follows_the_platform_as_it_switches() {
        // The platform switched under System: the mode with it; under a forced mode, no change.
        let os = [Some(false), Some(true), Some(false)];
        let modes: Vec<Mode> = os.iter().map(|&d| resolve(Setting::System, d)).collect();
        assert_eq!(modes, [Mode::Light, Mode::Dark, Mode::Light]);
        assert!(os.iter().all(|&d| resolve(Setting::Dark, d) == Mode::Dark));
    }

    #[test]
    fn the_setting_is_read_from_settings_json() {
        assert_eq!(from_settings("{}"), Setting::System);
        assert_eq!(from_settings(r#"{"theme":"light"}"#), Setting::Light);
        assert_eq!(from_settings("\u{feff}{\"theme\":\"Dark\"}"), Setting::Dark);
        assert_eq!(from_settings(r#"{"theme":"system"}"#), Setting::System);
        assert_eq!(from_settings(r#"{"theme":"sepia"}"#), Setting::System);
        assert_eq!(from_settings(r#"{"theme":1}"#), Setting::System);
        assert_eq!(from_settings("not json"), Setting::System);
        assert_eq!(Setting::Light.forced(), Some(Mode::Light));
        assert_eq!(Setting::System.forced(), None);
        assert_eq!(Mode::Light.name(), "light");
        assert_eq!(Mode::Dark.name(), "dark");
    }

    #[test]
    fn each_platform_says_its_mode() {
        assert_eq!(windows_dark(Some(0)), Some(true));
        assert_eq!(windows_dark(Some(1)), Some(false));
        assert_eq!(windows_dark(None), Some(false));
        assert_eq!(mac_dark(Some("NSAppearanceNameDarkAqua")), Some(true));
        assert_eq!(
            mac_dark(Some("NSAppearanceNameAccessibilityHighContrastDarkAqua")),
            Some(true)
        );
        assert_eq!(mac_dark(Some("NSAppearanceNameAqua")), Some(false));
        assert_eq!(mac_dark(None), None);
        // The portal first; its "no preference" (0), or none, GTK's.
        assert_eq!(linux_dark(Some(1), Some(false)), Some(true));
        assert_eq!(linux_dark(Some(2), Some(true)), Some(false));
        assert_eq!(linux_dark(Some(0), Some(true)), Some(true));
        assert_eq!(linux_dark(None, Some(false)), Some(false));
        assert_eq!(linux_dark(None, None), None);
    }

    #[test]
    fn linux_takes_the_desktops_gtk_preference_not_the_one_a_forced_mode_wrote() {
        // A light desktop (GTK not preferring dark at start, no portal), then Dark forced: tao's set_theme
        // makes GTK's live preference dark. The desktop is still light: System is Light again, and a
        // forced Dark is not the desktop's mode (chrome.rs gives the desktop's colors only in its mode).
        let desktop = desktop_gtk_dark(Some(Some(false)), Some(true));
        assert_eq!(desktop, Some(false));
        assert_eq!(
            resolve(Setting::System, linux_dark(None, desktop)),
            Mode::Light
        );
        // Likewise a dark desktop with Light forced.
        let desktop = desktop_gtk_dark(Some(Some(true)), Some(false));
        assert_eq!(
            resolve(Setting::System, linux_dark(None, desktop)),
            Mode::Dark
        );
        // The portal, which the app never writes, still comes first.
        assert_eq!(
            linux_dark(Some(1), desktop_gtk_dark(Some(Some(false)), Some(false))),
            Some(true)
        );
        // Not read at start (no GTK then): the live preference.
        assert_eq!(desktop_gtk_dark(None, Some(true)), Some(true));
        assert_eq!(desktop_gtk_dark(Some(None), Some(true)), None);
    }
}
