//! The window's chrome (its title bar and tab strip) in the color the platform gives its own, and the
//! window's corners as the platform rounds them (Settings > Window chrome color, src/chrome.ts;
//! `window_platform` in lib.rs).
//!
//! The colors are an active window's title bar and an inactive one's (`Chrome`). They are read from the
//! platform at start, and again when the platform says they changed: then the app tells the windows
//! (`EVENT`). On Windows a thread waits on the registry keys of the theme, the accent and high contrast;
//! on macOS each window hears its own appearance change (tao's `ThemeChanged`); on Linux GTK's theme
//! settings, GNOME's color scheme and KDE's `kdeglobals` are watched on GTK's thread.
//!
//! The corners: Windows 11 rounds them itself (DWM, `apply_rounded_corners` in lib.rs), and squares them
//! when the window is maximized; Windows 10 has square corners. On macOS the window's content view is
//! rounded to AppKit's own window radius (`round_corners`), with the system's shadow drawn from that
//! shape, and squared only while the window is full screen, as macOS's own windows are: a zoomed or
//! filled one keeps its round corners (`mac_zoom::square` in lib.rs, at each resize). On Linux no window
//! manager rounds an undecorated window: the page rounds itself (src/chrome.ts) by the desktop's radius
//! (`linux_radius`).
//!
//! The colors are those of the theme's mode (theme.rs): under System the platform's own, as it is; under
//! Light or Dark the platform's for that mode where it gives one (Windows' and macOS's, the window being
//! given that theme), else none, and the page takes its palette's bar color (src/chrome.ts). The mode
//! goes with them (`state`), so a switch of the platform's mode reaches the page as its colors do.

/// The event that tells the windows the platform's chrome colors or the theme's mode changed: its payload
/// is `state`'s.
pub const EVENT: &str = "platform-chrome";

/// The platform's chrome colors: an active window's title bar, and an inactive window's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Chrome {
    pub active: Rgb,
    pub inactive: Rgb,
}

impl Chrome {
    /// One color for both: where the platform's inactive title bars are its active ones' (macOS, GTK).
    #[cfg(any(target_os = "macos", target_os = "linux", test))]
    fn same(rgb: Rgb) -> Chrome {
        Chrome {
            active: rgb,
            inactive: rgb,
        }
    }
}

/// As the frontend takes it (src/chrome.ts): `{ active, inactive, theme }`, the colors each `#rrggbb`, or
/// null where the platform gives none for the mode, and the mode, "light" or "dark".
pub fn payload(colors: Option<Chrome>, mode: crate::theme::Mode) -> serde_json::Value {
    serde_json::json!({
        "active": colors.map(|c| c.active.hex()),
        "inactive": colors.map(|c| c.inactive.hex()),
        "theme": mode.name(),
    })
}

/// What `window` is told at its start (`window_platform`) and at each change (`EVENT`): the theme's mode,
/// and the platform's chrome colors for it (`colors_in`). On the main thread.
pub fn state(window: &tauri::WebviewWindow) -> serde_json::Value {
    let mode = crate::theme::mode();
    payload(colors_in(window, mode), mode)
}

/// A color, 8 bits a channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

impl Rgb {
    /// As CSS has it: `#rrggbb`.
    pub fn hex(self) -> String {
        format!("#{:02x}{:02x}{:02x}", self.0, self.1, self.2)
    }

    /// From channels of 0 to 1 (AppKit's, GTK's).
    #[cfg(any(target_os = "macos", target_os = "linux", test))]
    fn from_unit(r: f64, g: f64, b: f64) -> Rgb {
        let level = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
        Rgb(level(r), level(g), level(b))
    }
}

/// Windows 11's title bar for each theme: its apps' window background, which Mica falls back to,
/// `SolidBackgroundFillColorBase` (dark #202020, light #F3F3F3; microsoft-ui-xaml,
/// controls/dev/CommonStyles/Common_themeresources_any.xaml).
#[cfg(any(windows, test))]
const WINDOWS_DARK: Rgb = Rgb(0x20, 0x20, 0x20);
#[cfg(any(windows, test))]
const WINDOWS_11_LIGHT: Rgb = Rgb(0xf3, 0xf3, 0xf3);
/// Windows 10's light title bar is white; its dark one is Windows 11's.
#[cfg(any(windows, test))]
const WINDOWS_10_LIGHT: Rgb = Rgb(0xff, 0xff, 0xff);

/// A Windows color of 0xAABBGGRR (DWM's) or 0x00BBGGRR (a `COLORREF`).
#[cfg(any(windows, test))]
fn from_abgr(abgr: u32) -> Rgb {
    Rgb(abgr as u8, (abgr >> 8) as u8, (abgr >> 16) as u8)
}

/// What Windows' title bar colors come from: HKCU\Software\Microsoft\Windows\DWM's and
/// ...\CurrentVersion\Themes\Personalize's values, and the system's caption colors under high contrast.
#[cfg(any(windows, test))]
#[derive(Debug, Default)]
struct WindowsValues {
    /// "Show accent color on title bars and window borders": `ColorPrevalence` 1.
    prevalence: Option<u32>,
    /// `AccentColor`, and `AccentColorInactive` where the user has one (an inactive window's).
    accent: Option<u32>,
    accent_inactive: Option<u32>,
    /// `AppsUseLightTheme`: absent, light (Windows' default).
    apps_light: Option<u32>,
    windows_11: bool,
    /// Under a contrast theme (`SPI_GETHIGHCONTRAST`'s `HCF_HIGHCONTRASTON`), `COLOR_ACTIVECAPTION` and
    /// `COLOR_INACTIVECAPTION`, as `COLORREF`s.
    high_contrast: Option<(u32, u32)>,
}

/// Windows' normal title bar color for the theme, the same active or not: under a contrast theme its
/// active caption color, else the theme's for apps (the accent aside). The System frame's title row is
/// this one color (hand check 3: no change on focus).
#[cfg(any(windows, test))]
fn windows_title_row(v: &WindowsValues) -> Chrome {
    let quiet = WindowsValues {
        prevalence: None,
        accent: None,
        accent_inactive: None,
        apps_light: v.apps_light,
        windows_11: v.windows_11,
        high_contrast: v.high_contrast,
    };
    let c = windows_colors(&quiet);
    Chrome {
        active: c.active,
        inactive: c.active,
    }
}

/// `AppsUseLightTheme` as `mode` has it: 1 light, 0 dark.
#[cfg(any(windows, test))]
fn apps_light_for(mode: crate::theme::Mode) -> Option<u32> {
    Some(u32::from(mode == crate::theme::Mode::Light))
}

/// Windows' own `AppsUseLightTheme` (theme.rs `os_dark`).
#[cfg(windows)]
pub fn windows_apps_light() -> Option<u32> {
    windows::apps_light()
}

/// The title row's color now (`windows_title_row`), for DWM's caption (frame.rs).
#[cfg(windows)]
pub fn windows_title_row_now() -> Rgb {
    windows::title_row()
}

/// The title bar colors Windows gives a window: under a contrast theme, its caption colors; else where
/// the accent shows on title bars, the accent (an inactive window's `AccentColorInactive`, else the
/// theme's); else the theme's for apps, active and inactive alike.
#[cfg(any(windows, test))]
fn windows_colors(v: &WindowsValues) -> Chrome {
    if let Some((active, inactive)) = v.high_contrast {
        return Chrome {
            active: from_abgr(active),
            inactive: from_abgr(inactive),
        };
    }
    let theme = match (v.apps_light != Some(0), v.windows_11) {
        (false, _) => WINDOWS_DARK,
        (true, true) => WINDOWS_11_LIGHT,
        (true, false) => WINDOWS_10_LIGHT,
    };
    match (v.prevalence, v.accent) {
        (Some(1), Some(abgr)) => Chrome {
            active: from_abgr(abgr),
            inactive: v.accent_inactive.map_or(theme, from_abgr),
        },
        _ => Chrome {
            active: theme,
            inactive: theme,
        },
    }
}

#[cfg(windows)]
mod windows {
    use super::Chrome;

    #[repr(C)]
    struct HighContrast {
        size: u32,
        flags: u32,
        scheme: *mut u16,
    }
    #[link(name = "user32")]
    extern "system" {
        fn SystemParametersInfoW(
            action: u32,
            param: u32,
            value: *mut HighContrast,
            ini: u32,
        ) -> i32;
        fn GetSysColor(index: i32) -> u32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            key: isize,
            subkey: *const u16,
            value: *const u16,
            flags: u32,
            kind: *mut u32,
            data: *mut core::ffi::c_void,
            size: *mut u32,
        ) -> u32;
        fn RegOpenKeyExW(
            key: isize,
            subkey: *const u16,
            options: u32,
            access: u32,
            result: *mut isize,
        ) -> u32;
        fn RegCloseKey(key: isize) -> u32;
        fn RegNotifyChangeKeyValue(
            key: isize,
            subtree: i32,
            filter: u32,
            event: isize,
            asynchronous: i32,
        ) -> u32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateEventW(
            attributes: *const u8,
            manual: i32,
            initial: i32,
            name: *const u16,
        ) -> isize;
        fn WaitForMultipleObjects(count: u32, handles: *const isize, all: i32, ms: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }
    #[repr(C)]
    struct OsVersion {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut OsVersion) -> i32;
    }

    const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    const RRF_RT_REG_DWORD: u32 = 0x10;
    const KEY_NOTIFY: u32 = 0x10;
    const REG_NOTIFY_CHANGE_LAST_SET: u32 = 0x4;
    const INFINITE: u32 = u32::MAX;
    const WAIT_OBJECT_0: u32 = 0;
    pub const DWM: &str = "Software\\Microsoft\\Windows\\DWM";
    pub const PERSONALIZE: &str =
        "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";
    /// Written when a contrast theme is turned on or off.
    pub const HIGH_CONTRAST: &str = "Control Panel\\Accessibility\\HighContrast";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    /// A DWORD value under HKCU, or None where it is not there.
    fn dword(subkey: &str, value: &str) -> Option<u32> {
        let (subkey, value) = (wide(subkey), wide(value));
        let mut data = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: NUL-terminated strings; `data` and `size` describe a u32 buffer.
        let read = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&mut data as *mut u32).cast(),
                &mut size,
            )
        };
        (read == 0).then_some(data)
    }

    /// Windows 11 is build 22000 and later.
    fn windows_11() -> bool {
        let mut info = OsVersion {
            size: std::mem::size_of::<OsVersion>() as u32,
            major: 0,
            minor: 0,
            build: 0,
            platform: 0,
            service_pack: [0; 128],
        };
        // SAFETY: `info` is a correctly sized OSVERSIONINFOW with its size field set.
        unsafe { RtlGetVersion(&mut info) == 0 && info.build >= 22000 }
    }

    /// The caption colors of a contrast theme, while one is on.
    fn high_contrast() -> Option<(u32, u32)> {
        const SPI_GETHIGHCONTRAST: u32 = 0x42;
        const HCF_HIGHCONTRASTON: u32 = 0x1;
        const COLOR_ACTIVECAPTION: i32 = 2;
        const COLOR_INACTIVECAPTION: i32 = 3;
        let mut info = HighContrast {
            size: std::mem::size_of::<HighContrast>() as u32,
            flags: 0,
            scheme: std::ptr::null_mut(),
        };
        // SAFETY: `info` is a HIGHCONTRASTW with its size set; GetSysColor takes any index.
        let read = unsafe { SystemParametersInfoW(SPI_GETHIGHCONTRAST, info.size, &mut info, 0) };
        (read != 0 && info.flags & HCF_HIGHCONTRASTON != 0).then(|| unsafe {
            (
                GetSysColor(COLOR_ACTIVECAPTION),
                GetSysColor(COLOR_INACTIVECAPTION),
            )
        })
    }

    /// `AppsUseLightTheme`: Windows' app mode (theme.rs).
    pub fn apps_light() -> Option<u32> {
        dword(PERSONALIZE, "AppsUseLightTheme")
    }

    /// The title row's one color, as `colors` gives it in the System frame, in the theme's mode.
    pub fn title_row() -> super::Rgb {
        super::windows_title_row(&super::WindowsValues {
            prevalence: None,
            accent: None,
            accent_inactive: None,
            apps_light: super::apps_light_for(crate::theme::mode()),
            windows_11: windows_11(),
            high_contrast: high_contrast(),
        })
        .active
    }

    /// The title bar colors in `mode`: in the System frame the title row's one color
    /// (`windows_title_row`), in Termpaper's frame Windows' own for a window active and not
    /// (`windows_colors`). Windows has both modes' colors, whatever its own.
    pub fn colors(mode: crate::theme::Mode) -> Chrome {
        let values = super::WindowsValues {
            prevalence: dword(DWM, "ColorPrevalence"),
            accent: dword(DWM, "AccentColor"),
            accent_inactive: dword(DWM, "AccentColorInactive"),
            apps_light: super::apps_light_for(mode),
            windows_11: windows_11(),
            high_contrast: high_contrast(),
        };
        if crate::frame::system() {
            super::windows_title_row(&values)
        } else {
            super::windows_colors(&values)
        }
    }

    /// The mode and its colors now (`state`, which needs no window here).
    pub fn state() -> serde_json::Value {
        let mode = crate::theme::mode();
        super::payload(Some(colors(mode)), mode)
    }

    /// Calls `changed` with the state (`state`) each time a write to the theme's, the accent's or high
    /// contrast's key changes it, on a thread of its own that waits on the keys (`RegNotifyChangeKeyValue`);
    /// nothing runs between. A key that cannot be opened is not watched (high contrast's may be missing).
    pub fn watch(changed: impl Fn(serde_json::Value) + Send + 'static) {
        std::thread::spawn(move || {
            let mut keys = Vec::new();
            let mut events = Vec::new();
            watch_keys(&mut keys, &mut events, changed);
            // Only reached when watching failed: the keys and events go back.
            for event in events.into_iter().filter(|&e| e != 0) {
                // SAFETY: each event is a live handle from CreateEventW, closed once here.
                unsafe { CloseHandle(event) };
            }
            for key in keys {
                // SAFETY: each key is a live handle from RegOpenKeyExW, closed once here.
                unsafe { RegCloseKey(key) };
            }
        });
    }

    /// The loop of `watch`, filling `keys` and `events` for it to close if it returns.
    fn watch_keys(
        keys: &mut Vec<isize>,
        events: &mut Vec<isize>,
        changed: impl Fn(serde_json::Value),
    ) {
        for name in [DWM, PERSONALIZE, HIGH_CONTRAST] {
            let (name, mut key) = (wide(name), 0isize);
            // SAFETY: `name` is a NUL-terminated UTF-16 string and `key` a valid out pointer.
            let opened =
                unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, name.as_ptr(), 0, KEY_NOTIFY, &mut key) };
            if opened == 0 {
                keys.push(key);
            }
        }
        if keys.is_empty() {
            crate::applog::warn("chrome color: its registry keys cannot be watched");
            return;
        }
        // SAFETY: null attributes and name are allowed: an unnamed auto-reset event.
        events.extend(
            keys.iter()
                .map(|_| unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) }),
        );
        if events.contains(&0) {
            crate::applog::warn("chrome color: its change events cannot be made");
            return;
        }
        // SAFETY: keys[i] and events[i] are live handles, open for the whole loop.
        let arm = |i: usize| unsafe {
            RegNotifyChangeKeyValue(keys[i], 0, REG_NOTIFY_CHANGE_LAST_SET, events[i], 1) == 0
        };
        if !(0..keys.len()).all(arm) {
            crate::applog::warn("chrome color: its registry keys cannot be watched");
            return;
        }
        let count = keys.len() as u32;
        let mut last = state();
        loop {
            // SAFETY: `events` holds `count` live event handles.
            let i = unsafe { WaitForMultipleObjects(count, events.as_ptr(), 0, INFINITE) };
            if i >= WAIT_OBJECT_0 + count {
                crate::applog::warn("chrome color: waiting on its registry keys failed");
                return;
            }
            // A theme change writes several values: they are read once it has written them.
            std::thread::sleep(std::time::Duration::from_millis(100));
            if !arm(i as usize) {
                crate::applog::warn("chrome color: its registry keys cannot be watched again");
                return;
            }
            let now = state();
            if now != last {
                last = now.clone();
                changed(now);
            }
        }
    }
}

/// macOS's window background (`NSColor.windowBackgroundColor`) as macOS 26 has it, for a window it cannot
/// be read for: dark (50, 50, 50) and light (236, 236, 236).
#[cfg(target_os = "macos")]
const MAC_DARK: Rgb = Rgb(50, 50, 50);
#[cfg(target_os = "macos")]
const MAC_LIGHT: Rgb = Rgb(236, 236, 236);

/// `NSColor.windowBackgroundColor` in the window's appearance (its dark or light mode), in sRGB. On the
/// main thread.
#[cfg(target_os = "macos")]
fn mac_color(window: &tauri::WebviewWindow) -> Rgb {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send, sel};
    use std::cell::Cell;
    use std::rc::Rc;
    let fallback = match window.theme() {
        Ok(tauri::Theme::Light) => MAC_LIGHT,
        _ => MAC_DARK,
    };
    let Ok(ns_window) = window.ns_window() else {
        return fallback;
    };
    let ns_window = ns_window as *mut AnyObject;
    let read = || -> Option<Rgb> {
        // SAFETY: main thread (the caller's); NSColor and NSColorSpace have these class methods and
        // NSColor these instance methods; each result is checked for null.
        unsafe {
            let color: *mut AnyObject = msg_send![class!(NSColor), windowBackgroundColor];
            let space: *mut AnyObject = msg_send![class!(NSColorSpace), sRGBColorSpace];
            if color.is_null() || space.is_null() {
                return None;
            }
            let srgb: *mut AnyObject = msg_send![color, colorUsingColorSpace: space];
            if srgb.is_null() {
                return None;
            }
            let r: f64 = msg_send![srgb, redComponent];
            let g: f64 = msg_send![srgb, greenComponent];
            let b: f64 = msg_send![srgb, blueComponent];
            Some(Rgb::from_unit(r, g, b))
        }
    };
    // SAFETY: main thread; `ns_window` is the window's live NSWindow, which has
    // `effectiveAppearance`.
    let appearance: *mut AnyObject = unsafe { msg_send![ns_window, effectiveAppearance] };
    let in_appearance: Bool = if appearance.is_null() {
        Bool::NO
    } else {
        // SAFETY: `appearance` is non-null and live; every NSObject answers `respondsToSelector:`.
        unsafe {
            msg_send![appearance, respondsToSelector: sel!(performAsCurrentDrawingAppearance:)]
        }
    };
    if !in_appearance.as_bool() {
        return read().unwrap_or(fallback);
    }
    // A dynamic color resolves in the drawing appearance: the window's, for the block's length (macOS 11).
    let out = Rc::new(Cell::new(None));
    let into = out.clone();
    let block = block2::RcBlock::new(move || into.set(read()));
    // SAFETY: `appearance` answers the selector (checked above); the block lives through the call.
    unsafe {
        let _: () = msg_send![appearance, performAsCurrentDrawingAppearance: &*block];
    }
    out.get().unwrap_or(fallback)
}

/// The platform's chrome colors for `window` in `mode`, or None where the platform gives none for it.
/// Windows has both modes'; macOS's are the window's appearance's, which a forced mode is (theme.rs
/// `apply`); Linux's are the desktop's own theme's, so only where its mode is `mode`. On the main thread:
/// AppKit's and GTK's are read there.
fn colors_in(window: &tauri::WebviewWindow, mode: crate::theme::Mode) -> Option<Chrome> {
    #[cfg(windows)]
    {
        let _ = window;
        Some(windows::colors(mode))
    }
    #[cfg(target_os = "macos")]
    {
        let _ = mode;
        Some(Chrome::same(mac_color(window)))
    }
    #[cfg(target_os = "linux")]
    {
        let _ = window;
        linux::colors_in(mode)
    }
}

/// Tells every window of the app the platform's chrome colors each time they change. On Windows and
/// Linux, at setup (on the main thread, where GTK is); macOS's windows hear their own (`appearance_changed`).
pub fn watch(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        use tauri::Emitter;
        let app = app.clone();
        windows::watch(move |state| {
            let _ = app.emit(EVENT, state);
            crate::frame::title_row_changed(&app);
        });
    }
    #[cfg(target_os = "linux")]
    linux::watch(app);
    #[cfg(target_os = "macos")]
    let _ = app;
}

/// macOS: `window`'s appearance changed (dark or light mode, tao's `ThemeChanged`, which a forced mode's
/// `set_theme` makes too): it gets the mode and the color in its own appearance (each window hears its
/// own change). On the main thread.
#[cfg(target_os = "macos")]
pub fn appearance_changed(window: &tauri::Window) {
    use tauri::{Emitter, Manager};
    if let Some(webview) = window.get_webview_window(window.label()) {
        let _ = window.emit_to(window.label(), EVENT, state(&webview));
    }
}

/// Breeze's window corner radius: its decoration's `Frame_FrameRadius` (2.5) times the decoration's small
/// spacing, 2 (kdecoration/breeze.h and breezedecoration.cpp, Plasma 6.4). It rounds all four corners
/// where it draws borders (Plasma's default), and none while maximized.
#[cfg(any(target_os = "linux", test))]
const BREEZE_RADIUS: f64 = 5.0;
/// libadwaita's window radius, `--window-radius`: 15 px from libadwaita 1.7 (GNOME 48; `$button_radius`
/// 9 + 6), 12 px before (6 + 6; src/stylesheet/_common.scss).
#[cfg(any(target_os = "linux", test))]
const ADWAITA_RADIUS: f64 = 15.0;
#[cfg(any(target_os = "linux", test))]
const ADWAITA_RADIUS_BEFORE_48: f64 = 12.0;

/// Whether the Linux desktop the user sees is KDE Plasma: `XDG_CURRENT_DESKTOP` names KDE, or
/// `KDE_FULL_SESSION` is true.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn is_kde(current_desktop: Option<&str>, kde_full_session: Option<&str>) -> bool {
    names(current_desktop, "KDE")
        || kde_full_session.is_some_and(|v| v.eq_ignore_ascii_case("true"))
}

/// Whether `XDG_CURRENT_DESKTOP` (a list, `:` between) names `desktop`.
#[cfg(any(target_os = "linux", test))]
fn names(current_desktop: Option<&str>, desktop: &str) -> bool {
    current_desktop.is_some_and(|d| d.split(':').any(|name| name.eq_ignore_ascii_case(desktop)))
}

/// The corner radius of the Linux desktop's own windows, in CSS px, or 0 where it has none Termpaper
/// knows: KDE Plasma's (Breeze's), GNOME's (libadwaita's, by GNOME's version, `gnome_platform` from
/// /usr/share/gnome/gnome-version.xml; unknown, the current one's).
#[cfg(any(target_os = "linux", test))]
fn linux_radius(kde: bool, current_desktop: Option<&str>, gnome_platform: Option<u32>) -> f64 {
    if kde {
        BREEZE_RADIUS
    } else if names(current_desktop, "GNOME") {
        match gnome_platform {
            Some(v) if v < 48 => ADWAITA_RADIUS_BEFORE_48,
            _ => ADWAITA_RADIUS,
        }
    } else {
        0.0
    }
}

/// The GNOME platform version in gnome-version.xml's text (`<platform>48</platform>`).
#[cfg(any(target_os = "linux", test))]
fn gnome_platform(xml: &str) -> Option<u32> {
    let start = xml.find("<platform>")? + "<platform>".len();
    let end = start + xml[start..].find('<')?;
    xml[start..end].trim().parse().ok()
}

/// KDE's title bar colors in a `kdeglobals`: the Header color group's background (`[Colors:Header]`
/// `BackgroundNormal`; an inactive window's `[Colors:Header][Inactive]`'s, else the active one's), which
/// KWin gives the decoration where the color scheme has the group (src/decorations/decorationpalette.cpp),
/// else the legacy `[WM]` `activeBackground` and `inactiveBackground`.
#[cfg(any(target_os = "linux", test))]
fn kde_title_bars(kdeglobals: &str) -> Option<Chrome> {
    let entry = |group: &str, key: &str| -> Option<Rgb> {
        let mut inside = false;
        for line in kdeglobals.lines().map(str::trim) {
            if line.starts_with('[') {
                inside = line == group;
            } else if inside {
                let Some((k, v)) = line.split_once('=') else {
                    continue;
                };
                if k.trim() != key {
                    continue;
                }
                let mut parts = v.split(',').map(|p| p.trim().parse::<u8>());
                return match (parts.next(), parts.next(), parts.next()) {
                    (Some(Ok(r)), Some(Ok(g)), Some(Ok(b))) => Some(Rgb(r, g, b)),
                    _ => None,
                };
            }
        }
        None
    };
    if let Some(active) = entry("[Colors:Header]", "BackgroundNormal") {
        let inactive = entry("[Colors:Header][Inactive]", "BackgroundNormal").unwrap_or(active);
        return Some(Chrome { active, inactive });
    }
    let active = entry("[WM]", "activeBackground")?;
    let inactive = entry("[WM]", "inactiveBackground").unwrap_or(active);
    Some(Chrome { active, inactive })
}

/// Breeze Light's Header background, KDE's default color scheme (/usr/share/color-schemes/BreezeLight.colors).
#[cfg(target_os = "linux")]
const BREEZE_LIGHT_HEADER: Rgb = Rgb(222, 224, 226);

#[cfg(target_os = "linux")]
pub mod linux {
    use super::{Chrome, Rgb};
    use gtk::prelude::*;

    fn env(name: &str) -> Option<String> {
        std::env::var(name).ok()
    }

    fn kde() -> bool {
        super::is_kde(
            env("XDG_CURRENT_DESKTOP").as_deref(),
            env("KDE_FULL_SESSION").as_deref(),
        )
    }

    /// The user's kdeglobals ($XDG_CONFIG_HOME, else ~/.config).
    fn kdeglobals() -> Option<std::path::PathBuf> {
        let config = env("XDG_CONFIG_HOME")
            .filter(|d| !d.is_empty())
            .map(std::path::PathBuf::from)
            .or_else(|| env("HOME").map(|h| std::path::Path::new(&h).join(".config")))?;
        Some(config.join("kdeglobals"))
    }

    /// GNOME's color scheme preference (org.gnome.desktop.interface `color-scheme`, GNOME 42 on) is dark,
    /// where its schema is installed.
    fn gnome_prefers_dark() -> bool {
        let Some(schema) = gtk::gio::SettingsSchemaSource::default()
            .and_then(|s| s.lookup("org.gnome.desktop.interface", true))
        else {
            return false;
        };
        if !schema.has_key("color-scheme") {
            return false;
        }
        gtk::gio::Settings::new("org.gnome.desktop.interface")
            .string("color-scheme")
            .as_str()
            == "prefer-dark"
    }

    /// The GTK theme's title bar: a header bar set as an unshown window's title bar, its background drawn
    /// into an image and its middle read (a theme may draw it with a gradient or an image). Where GNOME
    /// prefers dark and GTK's theme is not its dark variant (GTK 3 does not follow GNOME's preference),
    /// the theme's dark variant's.
    pub fn gtk_title_bar() -> Option<Rgb> {
        let settings = gtk::Settings::default()?;
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        let read = header_bar_color(&settings, &window);
        // Destroyed whatever the read did: an unshown toplevel stays in GTK's list until it is.
        // SAFETY: the window is this function's own, unshown, and not used after.
        unsafe { window.destroy() };
        read
    }

    /// `line` in the log, unless it is what was said last.
    fn log_theme(line: &str) {
        static LAST: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        let mut last = LAST.lock().unwrap_or_else(|p| p.into_inner());
        if last.as_deref() != Some(line) {
            crate::applog::info(line);
            *last = Some(line.to_string());
        }
    }

    /// The background of a header bar set as `window`'s title bar, drawn and read (`gtk_title_bar`).
    fn header_bar_color(settings: &gtk::Settings, window: &gtk::Window) -> Option<Rgb> {
        let bar = gtk::HeaderBar::new();
        window.set_titlebar(Some(&bar));
        let context = bar.style_context();
        let theme = settings.gtk_theme_name().map(|n| n.to_string());
        let dark_already = settings.is_gtk_application_prefer_dark_theme()
            || theme
                .as_deref()
                .is_some_and(|n| n.to_lowercase().ends_with("-dark"));
        let gnome_dark = gnome_prefers_dark();
        // What was read, said once a change (tao 0.37 sets GTK's dark preference from the desktop portal
        // at each window's creation): which variant the title bar's color is drawn in.
        log_theme(&format!(
            "chrome: GTK theme {}, prefers dark {}, GNOME prefers dark {gnome_dark}: the {} variant's title bar",
            theme.as_deref().unwrap_or("(none)"),
            settings.is_gtk_application_prefer_dark_theme(),
            if dark_already || gnome_dark { "dark" } else { "light" }
        ));
        if !dark_already && gnome_dark {
            if let Some(provider) =
                gtk::CssProvider::named(theme.as_deref().unwrap_or("Adwaita"), Some("dark"))
            {
                context.add_provider(&provider, gtk::STYLE_PROVIDER_PRIORITY_THEME + 1);
            }
        }
        const SIZE: i32 = 32;
        let mut surface =
            gtk::cairo::ImageSurface::create(gtk::cairo::Format::ARgb32, SIZE, SIZE).ok()?;
        {
            let cr = gtk::cairo::Context::new(&surface).ok()?;
            context.save();
            // Unshown, the window is not active: its title bar would be drawn as a window's in the back.
            context.set_state(gtk::StateFlags::NORMAL);
            gtk::render_background(&context, &cr, 0.0, 0.0, f64::from(SIZE), f64::from(SIZE));
            context.restore();
        }
        surface.flush();
        let stride = surface.stride() as usize;
        let data = surface.data().ok()?;
        let at = (SIZE as usize / 2) * stride + (SIZE as usize / 2) * 4;
        // Cairo's ARGB32 is native-endian, premultiplied: B, G, R, A on a little-endian machine.
        let (b, g, r, a) = (data[at], data[at + 1], data[at + 2], data[at + 3]);
        drop(data);
        let unpremultiply =
            |c: u8| ((u32::from(c) * 255 + u32::from(a) / 2) / u32::from(a)).min(255) as u8;
        (a == 255).then_some(Rgb(r, g, b)).or_else(|| {
            // A translucent title bar (a theme for a compositor): its color as if opaque.
            (a > 0).then(|| Rgb(unpremultiply(r), unpremultiply(g), unpremultiply(b)))
        })
    }

    /// GTK's theme background, for a theme whose header bar draws nothing.
    fn gtk_window_bg() -> Option<Rgb> {
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        let color = window.style_context().lookup_color("theme_bg_color");
        // SAFETY: the window is this function's own, unshown, and not used after.
        unsafe { window.destroy() };
        let c = color?;
        Some(Rgb::from_unit(c.red(), c.green(), c.blue()))
    }

    /// For a theme that gives none: GTK 3 Adwaita's light title bar.
    const GTK_FALLBACK: Rgb = Rgb(0xeb, 0xeb, 0xeb);

    /// The desktop's colors where its own mode is `mode` (they are its theme's, of its mode), else none.
    /// Its own mode is theme.rs `os_mode`, from the portal and GTK's dark preference as the desktop set it,
    /// never the preference a forced mode wrote (tao's `set_theme`): taken from there, every forced mode
    /// would be the desktop's, and the strip would keep the desktop theme's color in the other mode.
    pub fn colors_in(mode: crate::theme::Mode) -> Option<Chrome> {
        (crate::theme::os_mode() == mode).then(colors)
    }

    /// The mode and its colors now (`state`, which needs no window here).
    fn state() -> serde_json::Value {
        let mode = crate::theme::mode();
        super::payload(colors_in(mode), mode)
    }

    pub fn colors() -> Chrome {
        if kde() {
            return kdeglobals()
                .and_then(|p| std::fs::read_to_string(p).ok())
                .and_then(|text| super::kde_title_bars(&text))
                .unwrap_or(Chrome::same(super::BREEZE_LIGHT_HEADER));
        }
        Chrome::same(
            gtk_title_bar()
                .or_else(gtk_window_bg)
                .unwrap_or(GTK_FALLBACK),
        )
    }

    /// The desktop's window corner radius (`linux_radius`).
    pub fn radius() -> f64 {
        let platform = std::fs::read_to_string("/usr/share/gnome/gnome-version.xml")
            .ok()
            .and_then(|xml| super::gnome_platform(&xml));
        super::linux_radius(kde(), env("XDG_CURRENT_DESKTOP").as_deref(), platform)
    }

    /// Tells every window the mode and colors whenever GTK's theme, GNOME's color scheme, KDE's
    /// kdeglobals or the portal's color scheme changes them. On GTK's thread; the watches live as long as
    /// the app.
    pub fn watch(app: &tauri::AppHandle) {
        use std::cell::RefCell;
        use std::rc::Rc;
        use tauri::Emitter;
        let last = Rc::new(RefCell::new(state()));
        let app = app.clone();
        let changed: Rc<dyn Fn()> = Rc::new(move || {
            let now = state();
            if *last.borrow() != now {
                *last.borrow_mut() = now.clone();
                let _ = app.emit(super::EVENT, now);
            }
        });
        {
            let changed = changed.clone();
            crate::theme::watch_portal(move || changed());
        }
        if let Some(settings) = gtk::Settings::default() {
            for property in ["gtk-theme-name", "gtk-application-prefer-dark-theme"] {
                let changed = changed.clone();
                settings.connect_notify_local(Some(property), move |_, _| changed());
            }
        }
        if kde() {
            if let Some(path) = kdeglobals() {
                // KDE writes kdeglobals anew (a rename): the file's folder is watched, for that file.
                let folder = path.parent().map(gtk::gio::File::for_path);
                if let Some(Ok(monitor)) = folder.map(|f| {
                    f.monitor_directory(
                        gtk::gio::FileMonitorFlags::WATCH_MOVES,
                        gtk::gio::Cancellable::NONE,
                    )
                }) {
                    let changed = changed.clone();
                    monitor.connect_changed(move |_, file, other, _| {
                        let ours = |f: Option<&gtk::gio::File>| {
                            f.and_then(|f| f.path()).as_deref() == Some(path.as_path())
                        };
                        if ours(Some(file)) || ours(other) {
                            changed();
                        }
                    });
                    std::mem::forget(monitor);
                }
            }
        } else if gtk::gio::SettingsSchemaSource::default()
            .and_then(|s| s.lookup("org.gnome.desktop.interface", true))
            .is_some_and(|s| s.has_key("color-scheme"))
        {
            let gnome = gtk::gio::Settings::new("org.gnome.desktop.interface");
            gnome.connect_changed(Some("color-scheme"), move |_, _| changed());
            std::mem::forget(gnome);
        }
    }
}

/// The corner radius the page rounds itself by, in CSS px: the Linux desktop's where a compositor shows
/// the window's transparent corners (`transparent_shows`), else 0. Windows' and macOS' corners are the
/// system's (`apply_rounded_corners` in lib.rs, `round_corners`), so the page draws none there.
pub fn page_radius(transparent_shows: bool) -> f64 {
    #[cfg(target_os = "linux")]
    if transparent_shows {
        return linux::radius();
    }
    let _ = transparent_shows;
    0.0
}

/// macOS's window corner radius, before macOS 26 (Big Sur's 10 pt), for where AppKit's cannot be read.
#[cfg(target_os = "macos")]
const MAC_RADIUS_BEFORE_26: f64 = 10.0;
/// macOS 26's, as `-[NSWindow _cornerRadius]` gives it for a titled window on 26.2.
#[cfg(target_os = "macos")]
const MAC_RADIUS_26: f64 = 12.0;

/// The corner radius AppKit gives a titled window here, in points: its private `_cornerRadius`, read from
/// one made for it and never shown; where it is not there, the radius of the macOS version. On the main
/// thread.
#[cfg(target_os = "macos")]
fn mac_radius() -> f64 {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, sel, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowStyleMask};
    use objc2_foundation::{NSPoint, NSProcessInfo, NSRect, NSSize};
    static RADIUS: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
    *RADIUS.get_or_init(|| {
        let major = NSProcessInfo::processInfo()
            .operatingSystemVersion()
            .majorVersion;
        let by_version = if major >= 26 {
            MAC_RADIUS_26
        } else {
            MAC_RADIUS_BEFORE_26
        };
        let Some(mtm) = MainThreadMarker::new() else {
            return by_version;
        };
        let style = NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::Miniaturizable
            | NSWindowStyleMask::Resizable;
        let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(400.0, 300.0));
        // SAFETY: main thread (`mtm`); a freshly allocated NSWindow with a valid rect, style and
        // backing.
        let window: Retained<NSWindow> = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                rect,
                style,
                NSBackingStoreType::Buffered,
                true,
            )
        };
        // SAFETY: `window` is live; ownership stays with the Retained (never closed).
        unsafe { window.setReleasedWhenClosed(false) };
        let object: &AnyObject = &window;
        // SAFETY: `object` is a live NSWindow; every NSObject answers `respondsToSelector:`.
        let responds: bool = unsafe { msg_send![object, respondsToSelector: sel!(_cornerRadius)] };
        let read: f64 = if responds {
            // SAFETY: `_cornerRadius` exists (checked above) and returns a CGFloat.
            unsafe { msg_send![object, _cornerRadius] }
        } else {
            0.0
        };
        if read > 0.0 && read < 64.0 {
            read
        } else {
            by_version
        }
    })
}

/// macOS: each window's corners as last set (`round_corners`), by label: rounded or not.
#[cfg(target_os = "macos")]
static ROUNDED: std::sync::Mutex<Option<std::collections::HashMap<String, bool>>> =
    std::sync::Mutex::new(None);

/// macOS: forgets a window gone (its label may come again, for a new window, which starts rounded).
#[cfg(target_os = "macos")]
pub fn forget(label: &str) {
    if let Some(rounded) = crate::session::lock(&ROUNDED).as_mut() {
        rounded.remove(label);
    }
    if let Some(resizes) = crate::session::lock(&RESIZES).as_mut() {
        resizes.remove(label);
    }
}

/// macOS: rounds `window`'s content view (and so the web view in it) to AppKit's window radius, or squares
/// it (`rounded` false: full screen), and gives the window the system's shadow, drawn from the window's
/// alpha (it is transparent and borderless: the shadow follows the rounded content, `refresh_shadow`);
/// nothing where its corners are already so (a resize asks at each step). On the main thread.
#[cfg(target_os = "macos")]
pub fn round_corners(window: &tauri::Window, rounded: bool) {
    use objc2::msg_send;
    use objc2::runtime::{AnyObject, Bool};
    let label = window.label().to_string();
    if crate::session::lock(&ROUNDED)
        .as_ref()
        .and_then(|r| r.get(&label))
        == Some(&rounded)
    {
        return;
    }
    let Ok(ns_window) = window.ns_window() else {
        return;
    };
    let ns_window = ns_window as *mut AnyObject;
    let radius = if rounded { mac_radius() } else { 0.0 };
    // SAFETY: main thread; `ns_window` is the window's live NSWindow; the view and layer are
    // checked for null and the selectors are NSView's, CALayer's and NSWindow's.
    unsafe {
        let view: *mut AnyObject = msg_send![ns_window, contentView];
        if view.is_null() {
            return;
        }
        let _: () = msg_send![view, setWantsLayer: Bool::YES];
        let layer: *mut AnyObject = msg_send![view, layer];
        if layer.is_null() {
            return;
        }
        let _: () = msg_send![layer, setCornerRadius: radius];
        let _: () = msg_send![layer, setMasksToBounds: Bool::new(radius > 0.0)];
        // Built shadowless (tauri.conf.json, `open_window`): macOS's own windows have one.
        let _: () = msg_send![ns_window, setHasShadow: Bool::YES];
    }
    // Recorded once applied: a window whose view was not there yet is rounded at its next call.
    crate::session::lock(&ROUNDED)
        .get_or_insert_with(Default::default)
        .insert(label, rounded);
    refresh_shadow(window);
}

/// macOS: the window's shadow drawn again from its alpha once its new shape is on screen: the layer's
/// change is committed (`CATransaction flush`) and the shadow redrawn on the main loop's next turn, not in
/// the turn that changed it (which would draw it from the shape before). A window gone meanwhile is left.
#[cfg(target_os = "macos")]
pub fn refresh_shadow(window: &tauri::Window) {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    // SAFETY: main thread; CATransaction has the class method `flush`.
    unsafe {
        let _: () = msg_send![class!(CATransaction), flush];
    }
    let later = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(ns_window) = later.ns_window() {
            // SAFETY: main thread; `ns_window` is the live window's NSWindow, which has
            // `invalidateShadow`.
            let _: () = unsafe { msg_send![ns_window as *mut AnyObject, invalidateShadow] };
        }
    });
}

/// macOS: each window's latest resize, by label: the shadow is drawn again once the latest has settled.
#[cfg(target_os = "macos")]
static RESIZES: std::sync::Mutex<Option<std::collections::HashMap<String, u64>>> =
    std::sync::Mutex::new(None);

/// How long after a window's last resize (or its page's load) its shadow is drawn again: the steps of a
/// live resize, the full-screen animation's end, the page's first paint have come by then.
#[cfg(target_os = "macos")]
const SHADOW_SETTLE: std::time::Duration = std::time::Duration::from_millis(250);

/// macOS: the shadow drawn again (`refresh_shadow`) SHADOW_SETTLE after the last of a run of calls for
/// `window`: at each resize, and when its page has loaded (a transparent window's shadow is its content's,
/// which the first paint makes). Each call costs a timer, which only the last acts on.
#[cfg(target_os = "macos")]
pub fn refresh_shadow_when_settled(window: &tauri::Window) {
    let label = window.label().to_string();
    let turn = {
        let mut resizes = crate::session::lock(&RESIZES);
        let turn = resizes
            .get_or_insert_with(Default::default)
            .entry(label.clone())
            .or_insert(0);
        *turn += 1;
        *turn
    };
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SHADOW_SETTLE).await;
        let latest = crate::session::lock(&RESIZES)
            .as_ref()
            .and_then(|r| r.get(&label).copied());
        if latest == Some(turn) {
            let main = window.clone();
            let _ = window.run_on_main_thread(move || refresh_shadow(&main));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_color_is_written_as_css_has_it() {
        assert_eq!(Rgb(0x20, 0x20, 0x20).hex(), "#202020");
        assert_eq!(Rgb(0, 120, 215).hex(), "#0078d7");
        assert_eq!(Rgb::from_unit(50.0 / 255.0, 1.2, -0.1), Rgb(50, 255, 0));
    }

    #[test]
    fn the_state_has_the_mode_and_its_colors_or_none() {
        use crate::theme::Mode;
        let state = payload(Some(Chrome::same(Rgb(0xf3, 0xf3, 0xf3))), Mode::Light);
        assert_eq!(
            state,
            serde_json::json!({ "active": "#f3f3f3", "inactive": "#f3f3f3", "theme": "light" })
        );
        // No color of the platform's for the mode: the page takes its palette's.
        assert_eq!(
            payload(None, Mode::Dark),
            serde_json::json!({ "active": null, "inactive": null, "theme": "dark" })
        );
    }

    #[test]
    fn windows_title_bars_are_the_modes_whatever_windows_own() {
        use crate::theme::Mode;
        let values = |mode| WindowsValues {
            apps_light: apps_light_for(mode),
            windows_11: true,
            ..WindowsValues::default()
        };
        assert_eq!(
            windows_colors(&values(Mode::Light)).active,
            WINDOWS_11_LIGHT
        );
        assert_eq!(windows_colors(&values(Mode::Dark)).active, WINDOWS_DARK);
    }

    #[test]
    fn the_system_frames_title_row_is_one_color_the_themes_whatever_the_accent() {
        let accent_on = WindowsValues {
            prevalence: Some(1),
            accent: Some(0xffd7_7800),
            accent_inactive: Some(0xff40_3020),
            apps_light: Some(0),
            windows_11: true,
            high_contrast: None,
        };
        let row = windows_title_row(&accent_on);
        assert_eq!((row.active, row.inactive), (WINDOWS_DARK, WINDOWS_DARK));
        let light = WindowsValues {
            apps_light: Some(1),
            ..accent_on
        };
        assert_eq!(windows_title_row(&light).inactive, WINDOWS_11_LIGHT);
        // Under a contrast theme: its active caption color, for both.
        let contrast = WindowsValues {
            high_contrast: Some((0x0000_ff00, 0x0000_0000)),
            ..WindowsValues::default()
        };
        let row = windows_title_row(&contrast);
        assert_eq!((row.active, row.inactive), (Rgb(0, 255, 0), Rgb(0, 255, 0)));
    }

    #[test]
    fn windows_title_bars_are_the_accent_where_it_is_on_else_the_theme() {
        let values = |prevalence, accent, accent_inactive, apps_light, windows_11| WindowsValues {
            prevalence,
            accent,
            accent_inactive,
            apps_light,
            windows_11,
            high_contrast: None,
        };
        let both = |rgb| Chrome {
            active: rgb,
            inactive: rgb,
        };
        // AccentColor is 0xAABBGGRR: 0xFFD77800 is (0, 120, 215). An inactive window's is the theme's...
        assert_eq!(
            windows_colors(&values(Some(1), Some(0xffd7_7800), None, Some(0), true)),
            Chrome {
                active: Rgb(0, 120, 215),
                inactive: WINDOWS_DARK
            }
        );
        // ...unless the user has an AccentColorInactive.
        assert_eq!(
            windows_colors(&values(
                Some(1),
                Some(0xffd7_7800),
                Some(0xff40_3020),
                Some(0),
                true
            ))
            .inactive,
            Rgb(0x20, 0x30, 0x40)
        );
        // The accent kept but not shown on title bars: the theme's.
        assert_eq!(
            windows_colors(&values(Some(0), Some(0xffd7_7800), None, Some(0), true)),
            both(WINDOWS_DARK)
        );
        assert_eq!(
            windows_colors(&values(None, None, None, Some(1), true)),
            both(WINDOWS_11_LIGHT)
        );
        assert_eq!(
            windows_colors(&values(None, None, None, Some(1), false)),
            both(WINDOWS_10_LIGHT)
        );
        assert_eq!(
            windows_colors(&values(None, None, None, Some(0), false)),
            both(WINDOWS_DARK)
        );
        // No theme value: light, Windows' default. On, with no accent color: the theme's.
        assert_eq!(
            windows_colors(&values(Some(1), None, None, None, true)),
            both(WINDOWS_11_LIGHT)
        );
    }

    #[test]
    fn windows_contrast_themes_take_the_caption_colors() {
        let v = WindowsValues {
            prevalence: Some(1),
            accent: Some(0xffd7_7800),
            high_contrast: Some((0x0000_0080, 0x00c0_c0c0)),
            ..Default::default()
        };
        assert_eq!(
            windows_colors(&v),
            Chrome {
                active: Rgb(0x80, 0, 0),
                inactive: Rgb(0xc0, 0xc0, 0xc0)
            }
        );
    }

    #[test]
    fn kde_title_bars_are_the_header_color_else_the_window_managers() {
        let plasma6 = "[ColorEffects:Disabled]
Color=56,56,56

[Colors:Header]
BackgroundAlternate=51,51,51
BackgroundNormal=44,44,44

[Colors:Header][Inactive]
BackgroundNormal=42,42,42

[WM]
activeBackground=40,40,40
";
        assert_eq!(
            kde_title_bars(plasma6),
            Some(Chrome {
                active: Rgb(44, 44, 44),
                inactive: Rgb(42, 42, 42)
            })
        );
        // The Inactive group is not the Header group; without one, an inactive window's is the active one's.
        let inactive_first = "[Colors:Header][Inactive]
BackgroundNormal=42,42,42
[Colors:Header]
BackgroundNormal = 41, 44, 48
";
        assert_eq!(
            kde_title_bars(inactive_first).map(|c| c.active),
            Some(Rgb(41, 44, 48))
        );
        assert_eq!(
            kde_title_bars(
                "[Colors:Header]
BackgroundNormal=41,44,48
"
            ),
            Some(Chrome::same(Rgb(41, 44, 48)))
        );
        // A scheme of before the Header group (Plasma 5.20): the window manager's.
        assert_eq!(
            kde_title_bars(
                "[WM]
activeBackground=227,229,231
inactiveBackground=239,240,241
"
            ),
            Some(Chrome {
                active: Rgb(227, 229, 231),
                inactive: Rgb(239, 240, 241)
            })
        );
        assert_eq!(
            kde_title_bars(
                "[Colors:Header]
BackgroundNormal=oops
"
            ),
            None
        );
        assert_eq!(kde_title_bars(""), None);
    }

    #[test]
    fn linux_corners_are_the_desktops() {
        assert!(is_kde(Some("KDE"), None));
        assert!(is_kde(None, Some("true")));
        assert!(!is_kde(Some("ubuntu:GNOME"), None));
        assert_eq!(linux_radius(true, Some("KDE"), None), BREEZE_RADIUS);
        assert_eq!(
            linux_radius(false, Some("ubuntu:GNOME"), None),
            ADWAITA_RADIUS
        );
        assert_eq!(linux_radius(false, Some("GNOME"), Some(48)), ADWAITA_RADIUS);
        assert_eq!(
            linux_radius(false, Some("GNOME"), Some(46)),
            ADWAITA_RADIUS_BEFORE_48
        );
        // A desktop Termpaper knows no radius of (XFCE, WSLg's, none): square.
        assert_eq!(linux_radius(false, Some("XFCE"), None), 0.0);
        assert_eq!(linux_radius(false, None, None), 0.0);
        assert_eq!(
            gnome_platform(
                "<gnome-version>\n  <platform>48</platform>\n  <minor>2</minor>\n</gnome-version>"
            ),
            Some(48)
        );
        assert_eq!(gnome_platform("<gnome-version/>"), None);
    }
}
