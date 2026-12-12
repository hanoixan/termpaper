//! macOS: Termpaper as the default terminal, as far as macOS has one: the app Launch Services opens shell
//! scripts and terminal links with. Turned on, Termpaper is the default for the script types and URL
//! schemes its Info.plist declares (`open_with.rs`); the handlers found before are kept, and put back when
//! it is turned off. Only an app bundle can be a handler: a bare development build cannot.
//!
//! macOS has no settings page for URL handlers, so this switch (Settings > Startup > Default terminal,
//! `--default-terminal`) is the way to it.

use std::path::PathBuf;

/// The script types Termpaper opens (Info.plist's documents), each in the Shell role.
pub const SCRIPT_TYPES: [&str; 3] = [
    "com.apple.terminal.shell-script",
    "public.shell-script",
    "public.unix-executable",
];

/// The URL schemes Termpaper opens (Info.plist's URL types).
pub const SCHEMES: [&str; 2] = ["ssh", "x-man-page"];

/// The app macOS opens them with when nothing else is kept to put back.
pub const TERMINAL_APP: &str = "com.apple.Terminal";

/// Why it cannot be turned on from a bare executable.
pub const NEEDS_THE_APP: &str =
    "Only Termpaper.app can be the default terminal: this copy of Termpaper is not an app bundle.";

/// What each handler was before Termpaper took it: (kind, name, bundle id), kind "type" or "scheme".
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, Default)]
pub struct Before {
    pub handlers: Vec<(String, String, String)>,
}

impl Before {
    /// The handler to put back for `kind` `name`: the one kept, unless it was Termpaper (`own`), else
    /// Terminal.
    pub fn back(&self, kind: &str, name: &str, own: &str) -> String {
        self.handlers
            .iter()
            .find(|(k, n, _)| k == kind && n == name)
            .map(|(_, _, b)| b.clone())
            .filter(|b| !b.eq_ignore_ascii_case(own))
            .unwrap_or_else(|| TERMINAL_APP.to_string())
    }
}

/// Where the handlers found before are kept: Termpaper's folder in Application Support.
fn before_file(identifier: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(
        PathBuf::from(home)
            .join("Library/Application Support")
            .join(identifier)
            .join("default-terminal.json"),
    )
}

#[cfg(target_os = "macos")]
mod ls {
    use objc2::rc::Retained;
    use objc2_foundation::{NSBundle, NSString};

    type CFStringRef = *const std::ffi::c_void;
    /// Launch Services' Shell role (`kLSRolesShell`).
    pub const ROLE_SHELL: u32 = 0x0000_0008;

    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn LSSetDefaultHandlerForURLScheme(scheme: CFStringRef, bundle: CFStringRef) -> i32;
        fn LSCopyDefaultHandlerForURLScheme(scheme: CFStringRef) -> CFStringRef;
        fn LSSetDefaultRoleHandlerForContentType(
            uti: CFStringRef,
            role: u32,
            bundle: CFStringRef,
        ) -> i32;
        fn LSCopyDefaultRoleHandlerForContentType(uti: CFStringRef, role: u32) -> CFStringRef;
    }

    fn cf(s: &NSString) -> CFStringRef {
        // NSString and CFString are toll-free bridged.
        s as *const NSString as CFStringRef
    }

    /// A CFString Launch Services gave (+1), as a String; None for none.
    fn take(s: CFStringRef) -> Option<String> {
        // SAFETY: a retained CFString (the Copy rule), bridged to NSString and released once by Retained.
        let s = unsafe { Retained::from_raw(s as *mut NSString) }?;
        Some(s.to_string())
    }

    /// This app's bundle identifier, if it runs as an app bundle.
    pub fn own() -> Option<String> {
        let bundle = NSBundle::mainBundle();
        let id = bundle.bundleIdentifier()?.to_string();
        bundle
            .bundlePath()
            .to_string()
            .ends_with(".app")
            .then_some(id)
    }

    pub fn scheme_handler(scheme: &str) -> Option<String> {
        // SAFETY: a valid CFString for the call; the result follows the Copy rule.
        take(unsafe { LSCopyDefaultHandlerForURLScheme(cf(&NSString::from_str(scheme))) })
    }

    pub fn type_handler(uti: &str) -> Option<String> {
        // SAFETY: as above.
        take(unsafe {
            LSCopyDefaultRoleHandlerForContentType(cf(&NSString::from_str(uti)), ROLE_SHELL)
        })
    }

    pub fn set_scheme(scheme: &str, bundle: &str) -> Result<(), String> {
        // SAFETY: valid CFStrings for the call.
        let status = unsafe {
            LSSetDefaultHandlerForURLScheme(
                cf(&NSString::from_str(scheme)),
                cf(&NSString::from_str(bundle)),
            )
        };
        (status == 0)
            .then_some(())
            .ok_or_else(|| format!("{scheme}: links to {bundle} refused ({status})"))
    }

    pub fn set_type(uti: &str, bundle: &str) -> Result<(), String> {
        // SAFETY: as above.
        let status = unsafe {
            LSSetDefaultRoleHandlerForContentType(
                cf(&NSString::from_str(uti)),
                ROLE_SHELL,
                cf(&NSString::from_str(bundle)),
            )
        };
        (status == 0)
            .then_some(())
            .ok_or_else(|| format!("{uti}: scripts to {bundle} refused ({status})"))
    }
}

/// Whether this app opens every script type and scheme.
#[cfg(target_os = "macos")]
pub fn is_on() -> bool {
    let Some(own) = ls::own() else {
        return false;
    };
    let is_own = |h: Option<String>| h.is_some_and(|h| h.eq_ignore_ascii_case(&own));
    SCRIPT_TYPES.iter().all(|t| is_own(ls::type_handler(t)))
        && SCHEMES.iter().all(|s| is_own(ls::scheme_handler(s)))
}

/// Whether it can be turned on here (an app bundle).
#[cfg(target_os = "macos")]
pub fn available() -> bool {
    ls::own().is_some()
}

/// Makes this app the handler of every script type and scheme, keeping those found before.
#[cfg(target_os = "macos")]
pub fn turn_on() -> Result<(), String> {
    let own = ls::own().ok_or(NEEDS_THE_APP)?;
    let mut before = Before::default();
    for t in SCRIPT_TYPES {
        if let Some(h) = ls::type_handler(t) {
            before.handlers.push(("type".into(), t.into(), h));
        }
    }
    for s in SCHEMES {
        if let Some(h) = ls::scheme_handler(s) {
            before.handlers.push(("scheme".into(), s.into(), h));
        }
    }
    if let Some(file) = before_file(&own) {
        // Kept only if they are not this app's already (a second "on" keeps the first's).
        let theirs = before
            .handlers
            .iter()
            .any(|(_, _, b)| !b.eq_ignore_ascii_case(&own));
        if theirs || !file.exists() {
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            let json = serde_json::to_string_pretty(&before).map_err(|e| e.to_string())?;
            std::fs::write(&file, json).map_err(|e| format!("{}: {e}", file.display()))?;
        }
    }
    for t in SCRIPT_TYPES {
        ls::set_type(t, &own)?;
    }
    for s in SCHEMES {
        ls::set_scheme(s, &own)?;
    }
    crate::applog::info("default terminal: on (scripts and ssh, x-man-page links)");
    Ok(())
}

/// Puts back the handlers kept (else Terminal) for those this app has.
#[cfg(target_os = "macos")]
pub fn turn_off() -> Result<(), String> {
    let Some(own) = ls::own() else {
        return Ok(());
    };
    let file = before_file(&own);
    let before: Before = file
        .as_ref()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mine = |h: Option<String>| h.is_some_and(|h| h.eq_ignore_ascii_case(&own));
    for t in SCRIPT_TYPES {
        if mine(ls::type_handler(t)) {
            ls::set_type(t, &before.back("type", t, &own))?;
        }
    }
    for s in SCHEMES {
        if mine(ls::scheme_handler(s)) {
            ls::set_scheme(s, &before.back("scheme", s, &own))?;
        }
    }
    if let Some(file) = file {
        let _ = std::fs::remove_file(file);
    }
    crate::applog::info("default terminal: off, the earlier handlers put back");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_handlers_are_the_ones_info_plist_declares() {
        let plist =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/macos/Info.plist"))
                .unwrap();
        for name in SCRIPT_TYPES.iter().chain(SCHEMES.iter()) {
            assert!(
                plist.contains(&format!("<string>{name}</string>")),
                "{name}"
            );
        }
    }

    #[test]
    fn off_puts_back_what_was_kept_else_terminal_never_termpaper() {
        let own = "com.termpaper.app";
        let before = Before {
            handlers: vec![
                (
                    "scheme".into(),
                    "ssh".into(),
                    "com.googlecode.iterm2".into(),
                ),
                (
                    "type".into(),
                    "public.shell-script".into(),
                    "COM.TERMPAPER.APP".into(),
                ),
            ],
        };
        assert_eq!(before.back("scheme", "ssh", own), "com.googlecode.iterm2");
        assert_eq!(
            before.back("type", "public.shell-script", own),
            TERMINAL_APP
        );
        assert_eq!(before.back("scheme", "x-man-page", own), TERMINAL_APP);
        let json = serde_json::to_string(&before).unwrap();
        assert_eq!(serde_json::from_str::<Before>(&json).unwrap(), before);
    }
}
