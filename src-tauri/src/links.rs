//! A link in a pane opened by the system (src/links.ts): the URL handed to the system's default handler
//! for its scheme (Windows' ShellExecute, macOS's `open`, `xdg-open` on Linux), never to the web engine,
//! which would show its own dialog or error page with the app's internal address.
//!
//! What the frontend may open: http:, https: and mailto: at once; any other scheme only once the user said
//! Open in Termpaper's own question (`asked`); javascript: and data: never (refused here too, and logged by
//! scheme alone). Only the app's own windows may ask (`frontend_log::caller_allowed`, defence in depth
//! behind what keeps frames from the IPC: the capability is for the app's local pages only, frames'
//! policies refuse the IPC protocol, WebView2 delivers no message from a frame, and Tauri gives its script
//! to the main frame alone on macOS and Linux).
//!
//! In a dev-harness run the harness takes the URL instead (`dev_harness::take_link`), so a check opens no
//! browser; it can let them through for a hand step.

/// What becomes of a link, by its scheme.
#[derive(Debug, PartialEq, Eq)]
pub enum Kind {
    /// Opened at once.
    Open,
    /// Opened once the user said Open.
    Ask,
    /// Never opened.
    Refuse,
}

/// The most of a URL handed on (the system's handlers take less: ShellExecute's limit is about 2 KiB
/// for some).
pub const MAX_URL_BYTES: usize = 32 * 1024;

/// What becomes of a link to `url`, by its scheme (the same rule as src/links.ts `linkVerdict`).
pub fn kind(url: &tauri::Url) -> Kind {
    match url.scheme() {
        "http" | "https" | "mailto" => Kind::Open,
        "javascript" | "data" => Kind::Refuse,
        _ => Kind::Ask,
    }
}

/// Whether the link may be opened: a URL whose scheme is not refused, and one asked about when it must be.
/// The URL as handed on (parsed, so in its normal form), or why not.
pub fn admit(url: &str, asked: bool) -> Result<tauri::Url, String> {
    if url.len() > MAX_URL_BYTES {
        return Err("the link is too long".into());
    }
    let parsed = tauri::Url::parse(url).map_err(|_| "not a URL".to_string())?;
    match kind(&parsed) {
        Kind::Refuse => Err(format!("a {}: link is never opened", parsed.scheme())),
        Kind::Ask if !asked => Err(format!(
            "a {}: link is opened only once the user said so",
            parsed.scheme()
        )),
        _ => Ok(parsed),
    }
}

/// Opens a link with the system's handler for its scheme (src/links.ts). Returns once it is handed on;
/// a handler that fails is logged.
#[tauri::command]
pub fn open_link(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
    url: String,
    asked: bool,
) -> Result<(), String> {
    let dev = if cfg!(debug_assertions) {
        tauri::Manager::config(&window).build.dev_url.clone()
    } else {
        None
    };
    let page = window.url().map_err(|e| e.to_string())?;
    if !crate::frontend_log::caller_allowed(
        crate::frontend_log::origin_of(request.headers()),
        &page,
        dev.as_ref(),
    ) {
        return Err("not the app's window".into());
    }
    let url = admit(&url, asked).inspect_err(|why| {
        crate::applog::warn(&format!(
            "window {}: a link was not opened: {why}",
            window.label()
        ));
    })?;
    if crate::dev_harness::take_link(url.as_str()) {
        return Ok(());
    }
    let scheme = url.scheme().to_string();
    let label = window.label().to_string();
    // Off the main thread: a handler may take its time to start (and ShellExecute wants COM of its own).
    std::thread::Builder::new()
        .name("open-link".into())
        .spawn(move || {
            if let Err(e) = system_open(url.as_str()) {
                crate::applog::warn(&format!(
                    "window {label}: the system did not open a {scheme}: link: {e}"
                ));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The system's default handler for `url`'s scheme, given it.
#[cfg(windows)]
fn system_open(url: &str) -> Result<(), String> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let file = HSTRING::from(url);
    // ShellExecute's own advice: COM initialised on the calling thread, single-threaded, no OLE1 DDE.
    let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    let done = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &file,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if com.is_ok() {
        unsafe { CoUninitialize() };
    }
    // Above 32 is success; at or below, an error code.
    let code = done.0 as isize;
    if code > 32 {
        Ok(())
    } else {
        Err(format!("ShellExecute gave {code}"))
    }
}

/// The system's default handler for `url`'s scheme, given it.
#[cfg(target_os = "macos")]
fn system_open(url: &str) -> Result<(), String> {
    // A URL (it has its scheme first), never an option.
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("open ended with {status}"))
    }
}

/// The system's default handler for `url`'s scheme, given it: by `xdg-open`, with the environment as it
/// was before an AppImage's start set it (appimage.rs), or by GIO where there is no `xdg-open`.
#[cfg(target_os = "linux")]
fn system_open(url: &str) -> Result<(), String> {
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    for (name, value) in crate::appimage::changes() {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
    match command.status() {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("xdg-open ended with {status}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            gio::AppInfo::launch_default_for_uri(url, None::<&gio::AppLaunchContext>)
                .map_err(|e| e.to_string())
        }
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_and_mail_links_open_at_once() {
        for url in [
            "http://example.com/",
            "https://example.com/a?b=c#d",
            "HTTPS://EXAMPLE.COM/",
            "mailto:someone@example.com",
        ] {
            assert!(admit(url, false).is_ok(), "{url}");
        }
    }

    #[test]
    fn other_schemes_open_only_once_asked() {
        for url in [
            "file:///C:/Windows/win.ini",
            "file:///etc/hosts",
            "vscode://file/c:/x.txt",
            "ssh://host",
            "tel:+15551234",
        ] {
            assert!(admit(url, false).is_err(), "{url}");
            assert!(admit(url, true).is_ok(), "{url}");
        }
    }

    #[test]
    fn script_and_inline_documents_never_open() {
        for url in [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "DATA:text/plain,x",
        ] {
            assert!(admit(url, true).is_err(), "{url}");
            assert!(admit(url, false).is_err(), "{url}");
        }
    }

    #[test]
    fn what_is_not_a_url_or_too_long_is_refused() {
        assert!(admit("", true).is_err());
        assert!(admit("example.com", true).is_err());
        assert!(admit("/etc/passwd", true).is_err());
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL_BYTES));
        assert!(admit(&long, false).is_err());
    }

    #[test]
    fn the_url_handed_on_is_in_its_normal_form() {
        assert_eq!(
            admit("https://example.com/a b", false).unwrap().as_str(),
            "https://example.com/a%20b"
        );
    }
}
