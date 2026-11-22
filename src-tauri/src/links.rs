//! A link in a pane opened by the system (src/links.ts): handed to the system's default handler for its
//! scheme (Windows' ShellExecute, macOS's `open`, `xdg-open` on Linux), never to the web engine, which would
//! show its own dialog or error page with the app's internal address.
//!
//! The owner's rule (`judge`), on the link as normalised first (`normalise`: control, bidi and zero-width
//! characters and surrounding whitespace taken out; the URL parser then lowercases the scheme and
//! percent-encodes the rest; a file: path is percent-decoded before it is judged):
//! - http:, https: and mailto: open at once (a mailto: link's attachment parameters dropped: some mail
//!   programs attach the file they name);
//! - refused outright, and logged (by kind, never the link):
//!   - javascript:, vbscript: and data:;
//!   - a scheme of one letter: a drive's path (`C:\...`) parsed as a URL;
//!   - Windows' protocol handlers known to have been abused (`ABUSED_SCHEMES`);
//!   - a file: link to another machine (a host other than localhost, or a UNC path in any spelling), which
//!     Windows would connect to with the user's credentials;
//!   - a file: link to a program or a script (`runs`: by type, and on macOS and Linux by the execute bit),
//!     or to nothing that is there;
//! - any other scheme, and a file: link to a document or a folder, after Termpaper's own question, which
//!   shows the real path the link resolves to (symbolic links followed).
//!
//! `link_check` judges for the question; `open_link` judges again before it opens, so what the question
//! showed is what opens, and a link not asked about is not opened. Only the app's own windows may call
//! either (`frontend_log::caller_allowed`, defence in depth behind what keeps frames from the IPC: the
//! capability is for the app's local pages only, frames' policies refuse the IPC protocol, WebView2
//! delivers no message from a frame, and Tauri gives its script to the main frame alone on macOS and Linux).
//!
//! In a dev-harness run the harness takes the link instead (`dev_harness::take_link`), so a check opens no
//! browser; it can let them through for a hand step.

use std::path::{Path, PathBuf};

/// What becomes of a link.
#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Opened at once.
    Open,
    /// Opened once the user said Open.
    Ask,
    /// Never opened, and why (no part of the link in it: it is logged).
    Refuse(&'static str),
}

/// A link judged: what becomes of it, its scheme, what the question shows, and what the system is given.
#[derive(Debug)]
pub struct Judged {
    pub verdict: Verdict,
    pub scheme: String,
    /// What the question shows: the URL, or for a file: link the real path it resolves to.
    pub shown: String,
    /// A file: link to a folder.
    pub folder: bool,
    /// What the system's handler is given.
    hand_on: String,
}

/// The most of a link judged (the system's handlers take less: ShellExecute's limit is about 2 KiB for some).
pub const MAX_URL_BYTES: usize = 32 * 1024;

/// Windows protocol handlers that pages and documents have used to run code, fetch and run remote content,
/// or leak credentials, refused outright whatever the platform. Sources:
/// - `ms-msdt`: "Follina", CVE-2022-30190 (Microsoft Security Response Center, 2022-05-30);
/// - `search-ms`, `search`: remote search results that show attacker files as local ones (Trellix, "search-ms
///   URI protocol handler abuse", 2022; Hacker House's Follina follow-up, 2022-06);
/// - `ms-officecmd`: Positive Security, "Windows 10 RCE: the exploit is in the link", 2021-12;
/// - `ms-cxh`, `ms-cxh-full`: CVE-2022-26919-era handler research (Positive Security, 2022), MSRC case;
/// - `ms-word`, `ms-excel`, `ms-powerpoint`, `ms-visio`, `ms-access`, `ms-publisher`, `ms-project`,
///   `ms-infopath`, `ms-spd`: Office URI schemes (Microsoft, "Office URI Schemes"), whose `ofe|u|` and `ofv|u|`
///   commands open a remote document, sending the user's NTLM credentials (Mandiant and others, 2021-2023);
/// - `ms-appinstaller`: installs packages from the web, abused by malware and turned off by Microsoft
///   (MSRC, "Microsoft addresses App Installer abuse", 2023-12-28);
/// - `hcp`: CVE-2010-1885 (Help and Support Center); `its`, `ms-its`, `mk`, `mhtml`: CHM and MHTML handlers,
///   CVE-2005-1208 and CVE-2021-40444's family;
/// - `shell`: opens shell folders and runs their items; `vbscript`: script, as javascript:.
pub const ABUSED_SCHEMES: &[&str] = &[
    "ms-msdt",
    "search-ms",
    "search",
    "ms-officecmd",
    "ms-cxh",
    "ms-cxh-full",
    "ms-word",
    "ms-excel",
    "ms-powerpoint",
    "ms-visio",
    "ms-access",
    "ms-publisher",
    "ms-project",
    "ms-infopath",
    "ms-spd",
    "ms-appinstaller",
    "hcp",
    "its",
    "ms-its",
    "mk",
    "mhtml",
    "shell",
];

/// Files that run when opened, by extension (lower case, without the dot), on any platform: Windows'
/// programs, scripts, installers and shortcuts (with PATHEXT's too, `runs`); macOS's apps, installers and
/// Terminal and Automator files; Linux's desktop entries, AppImages and shell scripts.
pub const PROGRAM_EXTENSIONS: &[&str] = &[
    // Windows
    "exe",
    "com",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "psd1",
    "ps1xml",
    "psc1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "ws",
    "wsc",
    "msi",
    "msp",
    "mst",
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "appinstaller",
    "lnk",
    "url",
    "scr",
    "pif",
    "cpl",
    "hta",
    "reg",
    "inf",
    "scf",
    "application",
    "appref-ms",
    "gadget",
    "jar",
    "msc",
    "msh",
    "sct",
    "shb",
    "shs",
    "library-ms",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "diagcab",
    "chm",
    "mht",
    "mhtml",
    "xbap",
    "website",
    "vb",
    "dll",
    "sys",
    "drv",
    "ocx",
    // macOS
    "app",
    "command",
    "tool",
    "terminal",
    "workflow",
    "action",
    "pkg",
    "mpkg",
    "scpt",
    "scptd",
    "applescript",
    "webloc",
    "inetloc",
    "fileloc",
    "prefpane",
    "osax",
    "kext",
    "dmg",
    // Linux (and any Unix)
    "desktop",
    "sh",
    "bash",
    "zsh",
    "csh",
    "ksh",
    "fish",
    "appimage",
    "run",
    "bin",
    "deb",
    "rpm",
    "flatpakref",
    "snap",
];

/// The link as judged: control (C0, C1), bidi and zero-width characters taken out, and surrounding whitespace.
pub fn normalise(raw: &str) -> String {
    raw.chars()
        .filter(|&c| {
            !(c.is_control()
                || matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}'))
        })
        .collect::<String>()
        .trim()
        .to_string()
}

/// Percent-decoding of `text`, bytes that are not UTF-8 replaced.
fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Whether a file: link's path (percent-decoded) names another machine or a device in any spelling:
/// `//server/share`, `\\server\share`, `\\?\UNC\server`, `\\.\device`, `\??\`, with either slash.
fn remote_path(decoded: &str) -> bool {
    let p = decoded.replace('\\', "/");
    let rest = p.trim_start_matches('/');
    let lower = rest.to_ascii_lowercase();
    p.starts_with("//")
        || lower.starts_with("?/")
        || lower.starts_with("??/")
        || lower.starts_with("./")
        || lower.starts_with("unc/")
        || lower.contains("/unc/")
}

/// Whether `path` (resolved, its `meta`) runs when opened: a program, a script, an installer, a shortcut,
/// an app bundle (or a path inside one), or on macOS and Linux a file with an execute bit.
fn runs(path: &Path, meta: &std::fs::Metadata) -> bool {
    let pathext: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_default()
            .split(';')
            .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|e| !e.is_empty())
            .collect()
    } else {
        Vec::new()
    };
    let program = |ext: &str| {
        let ext = ext.to_ascii_lowercase();
        PROGRAM_EXTENSIONS.contains(&ext.as_str()) || pathext.contains(&ext)
    };
    if path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(program)
    {
        return true;
    }
    // A path inside a bundle (an .app's own program, say).
    let in_bundle = path.ancestors().skip(1).any(|a| {
        a.extension().and_then(|e| e.to_str()).is_some_and(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "app" | "workflow" | "prefpane" | "pkg" | "mpkg"
            )
        })
    });
    if in_bundle {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.is_file() && meta.permissions().mode() & 0o111 != 0 {
            return true;
        }
    }
    #[cfg(not(unix))]
    let _ = meta;
    false
}

/// The path as the question shows it: Windows' verbatim prefix taken off.
fn shown_path(real: &Path) -> String {
    let text = real.to_string_lossy();
    text.strip_prefix(r"\\?\")
        .map(str::to_string)
        .unwrap_or_else(|| text.into_owned())
}

/// A file: link judged: the real path it resolves to and whether it is a folder, or why it is refused.
fn judge_file(text: &str, url: &tauri::Url) -> Result<(PathBuf, bool), &'static str> {
    // As written: four slashes or more (in any spelling) before the path are a UNC path, whatever the
    // parser makes of them.
    let written = percent_decoded(text.get(5..).unwrap_or("")).replace('\\', "/");
    if written.starts_with("////") {
        return Err("it is on another machine");
    }
    match url.host_str() {
        None | Some("") => {}
        Some(host) if host.eq_ignore_ascii_case("localhost") => {}
        Some(_) => return Err("it is on another machine"),
    }
    if remote_path(&percent_decoded(url.path())) {
        return Err("it is on another machine");
    }
    let path = url.to_file_path().map_err(|()| "it is not a local path")?;
    let real = std::fs::canonicalize(&path).map_err(|_| "it is not there")?;
    // A mapped or network drive resolves to its share: another machine too.
    if remote_path(&shown_path(&real))
        || real
            .to_string_lossy()
            .to_ascii_lowercase()
            .starts_with(r"\\?\unc\")
    {
        return Err("it is on another machine");
    }
    let meta = std::fs::metadata(&real).map_err(|_| "it is not there")?;
    if runs(&real, &meta) {
        return Err("it is a program or a script");
    }
    Ok((real, meta.is_dir()))
}

/// A mailto: link without the parameters some mail programs take as files to attach.
fn without_attachments(url: &tauri::Url) -> tauri::Url {
    let mut out = url.clone();
    if url.query().is_none() {
        return out;
    }
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| {
            !matches!(
                k.to_ascii_lowercase().as_str(),
                "attach" | "attachment" | "x-attach" | "attachments"
            )
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if kept.is_empty() {
        out.set_query(None);
    } else {
        out.query_pairs_mut().clear().extend_pairs(kept);
    }
    out
}

/// What becomes of a link (the owner's rule: the module's doc).
pub fn judge(raw: &str) -> Judged {
    let refused = |scheme: &str, why| Judged {
        verdict: Verdict::Refuse(why),
        scheme: scheme.to_string(),
        shown: String::new(),
        folder: false,
        hand_on: String::new(),
    };
    if raw.len() > MAX_URL_BYTES {
        return refused("", "it is too long");
    }
    let text = normalise(raw);
    let Ok(url) = tauri::Url::parse(&text) else {
        return refused("", "it is not a URL");
    };
    let scheme = url.scheme().to_string();
    match scheme.as_str() {
        "http" | "https" => Judged {
            verdict: Verdict::Open,
            shown: url.to_string(),
            hand_on: url.to_string(),
            scheme,
            folder: false,
        },
        "mailto" => {
            let url = without_attachments(&url);
            Judged {
                verdict: Verdict::Open,
                shown: url.to_string(),
                hand_on: url.to_string(),
                scheme,
                folder: false,
            }
        }
        "javascript" | "vbscript" | "data" => {
            refused(&scheme, "it is script or an inline document")
        }
        s if s.len() == 1 => refused(&scheme, "it is a drive's path, not a link"),
        s if ABUSED_SCHEMES.contains(&s) => {
            refused(&scheme, "its handler has been used to run programs")
        }
        "file" => match judge_file(&text, &url) {
            Ok((real, folder)) => Judged {
                verdict: Verdict::Ask,
                shown: shown_path(&real),
                // Windows is given the path; elsewhere the path's own file: URL.
                hand_on: if cfg!(windows) {
                    shown_path(&real)
                } else {
                    tauri::Url::from_file_path(&real)
                        .map(|u| u.to_string())
                        .unwrap_or_default()
                },
                scheme,
                folder,
            },
            Err(why) => refused(&scheme, why),
        },
        _ => Judged {
            verdict: Verdict::Ask,
            shown: url.to_string(),
            hand_on: url.to_string(),
            scheme,
            folder: false,
        },
    }
}

/// Whether the caller is one of the app's own windows (`frontend_log::caller_allowed`).
fn from_app(
    window: &tauri::WebviewWindow,
    request: &tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let dev = if cfg!(debug_assertions) {
        tauri::Manager::config(window).build.dev_url.clone()
    } else {
        None
    };
    let page = window.url().map_err(|e| e.to_string())?;
    if crate::frontend_log::caller_allowed(
        crate::frontend_log::origin_of(request.headers()),
        &page,
        dev.as_ref(),
    ) {
        Ok(())
    } else {
        Err("not the app's window".into())
    }
}

/// Logs a refusal: the scheme and why, never the link.
fn log_refusal(window: &tauri::WebviewWindow, judged: &Judged) {
    if let Verdict::Refuse(why) = judged.verdict {
        let scheme = if judged.scheme.is_empty() {
            String::new()
        } else {
            format!("{}: ", judged.scheme)
        };
        crate::applog::warn(&format!(
            "window {}: a {scheme}link was refused: {why}",
            window.label()
        ));
    }
}

/// What the question before a link shows (src/links.ts): what becomes of it (`open`, `ask` or `refuse`,
/// a refusal logged), its scheme, what to show (the URL, or a file: link's real path), and whether that is a
/// folder.
#[tauri::command]
pub fn link_check(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
    url: String,
) -> Result<serde_json::Value, String> {
    from_app(&window, &request)?;
    let judged = judge(&url);
    log_refusal(&window, &judged);
    let verdict = match judged.verdict {
        Verdict::Open => "open",
        Verdict::Ask => "ask",
        Verdict::Refuse(_) => "refuse",
    };
    Ok(serde_json::json!({
        "verdict": verdict,
        "scheme": judged.scheme,
        "shown": judged.shown,
        "folder": judged.folder,
    }))
}

/// Whether a link may be opened now (judged again): what the system is given, or why not.
pub fn admit(url: &str, asked: bool) -> Result<Judged, String> {
    let judged = judge(url);
    match judged.verdict {
        Verdict::Refuse(why) => Err(format!("a {}: link is never opened: {why}", judged.scheme)),
        Verdict::Ask if !asked => Err(format!(
            "a {}: link is opened only once the user said so",
            judged.scheme
        )),
        _ => Ok(judged),
    }
}

/// Opens a link with the system's handler for its scheme (src/links.ts), judged again first. Returns once it
/// is handed on; a handler that fails is logged.
#[tauri::command]
pub fn open_link(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
    url: String,
    asked: bool,
) -> Result<(), String> {
    from_app(&window, &request)?;
    let judged = judge(&url);
    log_refusal(&window, &judged);
    let judged = admit(&url, asked).inspect_err(|why| {
        if !matches!(judged.verdict, Verdict::Refuse(_)) {
            crate::applog::warn(&format!(
                "window {}: a link was not opened: {why}",
                window.label()
            ));
        }
    })?;
    // The harness is told what the system would be given (a mailto: link without its attachments), or for
    // a file: link the link itself (what is given is a path, the machine's own).
    let told = if judged.scheme == "file" {
        normalise(&url)
    } else {
        judged.hand_on.clone()
    };
    if crate::dev_harness::take_link(&told) {
        return Ok(());
    }
    let scheme = judged.scheme;
    let given = judged.hand_on;
    let label = window.label().to_string();
    // Off the main thread: a handler may take its time to start (and ShellExecute wants COM of its own).
    std::thread::Builder::new()
        .name("open-link".into())
        .spawn(move || {
            if let Err(e) = system_open(&given) {
                crate::applog::warn(&format!(
                    "window {label}: the system did not open a {scheme}: link: {e}"
                ));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The system's default handler for `target` (a URL, or a file's path), given it.
#[cfg(windows)]
fn system_open(target: &str) -> Result<(), String> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let file = HSTRING::from(target);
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

    fn refused(url: &str) -> bool {
        matches!(judge(url).verdict, Verdict::Refuse(_))
            && admit(url, true).is_err()
            && admit(url, false).is_err()
    }

    /// A folder of the test's own, with files in it.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("termpaper-links-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
        fn file(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            std::fs::write(&path, "x").unwrap();
            path
        }
        fn url(path: &Path) -> String {
            tauri::Url::from_file_path(path).unwrap().to_string()
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn web_and_mail_links_open_at_once() {
        for url in [
            "http://example.com/",
            "https://example.com/a?b=c#d",
            "HTTPS://EXAMPLE.COM/",
            "mailto:someone@example.com",
        ] {
            assert_eq!(judge(url).verdict, Verdict::Open, "{url}");
            assert!(admit(url, false).is_ok(), "{url}");
        }
    }

    #[test]
    fn a_mailto_links_attachments_are_dropped() {
        let j = judge("mailto:a@example.com?subject=hi&attach=%2Fhome%2Fme%2F.ssh%2Fid_rsa&Attachment=x&body=b");
        assert_eq!(j.hand_on, "mailto:a@example.com?subject=hi&body=b");
        assert_eq!(
            judge("mailto:a@example.com?attach=x").hand_on,
            "mailto:a@example.com"
        );
        assert_eq!(
            judge("mailto:a@example.com").hand_on,
            "mailto:a@example.com"
        );
    }

    #[test]
    fn other_schemes_open_only_once_asked() {
        for url in [
            "vscode://file/c:/x.txt",
            "ssh://host",
            "tel:+15551234",
            "zoommtg://x",
        ] {
            assert_eq!(judge(url).verdict, Verdict::Ask, "{url}");
            assert!(admit(url, false).is_err(), "{url}");
            assert!(admit(url, true).is_ok(), "{url}");
        }
    }

    #[test]
    fn script_inline_documents_drives_and_abused_handlers_are_refused() {
        for url in [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "vbscript:msgbox(1)",
            "data:text/html,<script>alert(1)</script>",
            "DATA:text/plain,x",
            r"C:\Windows\System32\calc.exe",
            "c:/Windows/System32/calc.exe",
            "D:\\x.pdf",
            "ms-msdt:/id PCWDiagnostic /skip force",
            "MS-MSDT:x",
            "search-ms:query=x&crumb=location:\\\\attacker\\share",
            "search:query=x",
            "ms-officecmd:{}",
            "ms-cxh:x",
            "ms-cxh-full:x",
            "ms-word:ofe|u|https://attacker.example/x.docx",
            "ms-appinstaller:?source=https://attacker.example/x.msix",
            "hcp://services/search?query=x",
            "its:x.chm::/x.htm",
            "mk:@MSITStore:x.chm",
            "shell:startup",
        ] {
            assert!(refused(url), "{url}");
        }
    }

    #[test]
    fn control_bidi_and_whitespace_are_taken_out_before_judging() {
        assert!(refused(" java\tscript:alert(1)"));
        assert!(refused("\u{202E}javascript:alert(1)"));
        assert!(refused("ms-\u{200B}msdt:x"));
        assert!(refused("\u{0000}ms-msdt:x"));
        assert_eq!(
            normalise(" \u{2066}https://example.com/\u{2069}\n"),
            "https://example.com/"
        );
        assert_eq!(judge("\u{202E}https://example.com/").verdict, Verdict::Open);
    }

    #[test]
    fn a_file_link_to_another_machine_is_refused_in_any_spelling() {
        for url in [
            "file://attacker.example/share/report.pdf",
            "FILE://ATTACKER/share/x.pdf",
            "file:////attacker/share/x.pdf",
            "file://///attacker/share/x.pdf",
            "file:///%5C%5Cattacker%5Cshare%5Cx.pdf",
            "file:///%2F%2Fattacker/share/x.pdf",
            r"file:///\\attacker\share\x.pdf",
            "file:///%5C%5C%3F%5CUNC%5Cattacker%5Cshare%5Cx.pdf",
            "file:///%5C%5C.%5Cpipe%5Cx",
            "file://127.0.0.1/c$/x.pdf",
        ] {
            assert!(refused(url), "{url}");
            assert_eq!(
                judge(url).verdict,
                Verdict::Refuse("it is on another machine"),
                "{url}"
            );
        }
    }

    #[test]
    fn a_file_link_to_a_program_or_a_script_is_refused() {
        let s = Scratch::new("programs");
        for name in [
            "tool.exe",
            "Tool.EXE",
            "run.bat",
            "run.cmd",
            "x.ps1",
            "x.vbs",
            "x.js",
            "x.msi",
            "x.lnk",
            "x.scr",
            "x.hta",
            "x.desktop",
            "x.sh",
            "x.command",
            "x.AppImage",
            "x.url",
            "x.reg",
        ] {
            let url = Scratch::url(&s.file(name));
            assert_eq!(
                judge(&url).verdict,
                Verdict::Refuse("it is a program or a script"),
                "{name}"
            );
            // Percent-encoded and upper-cased, the same.
            let encoded = url.replace('.', "%2E");
            assert!(refused(&encoded), "{encoded}");
        }
        let app = s.0.join("Thing.app");
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        assert!(refused(&Scratch::url(&app)));
        let inner = app.join("Contents/MacOS/Thing");
        std::fs::write(&inner, "x").unwrap();
        assert!(refused(&Scratch::url(&inner)));
    }

    #[cfg(unix)]
    #[test]
    fn a_file_link_to_a_file_with_an_execute_bit_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let s = Scratch::new("exec");
        let tool = s.file("tool");
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(refused(&Scratch::url(&tool)));
        // A link to it is followed: the link's target is judged.
        let link = s.0.join("notes.txt");
        std::os::unix::fs::symlink(&tool, &link).unwrap();
        assert!(refused(&Scratch::url(&link)));
    }

    #[test]
    fn a_file_link_to_a_document_or_a_folder_asks_showing_its_real_path() {
        let s = Scratch::new("docs");
        let doc = s.file("notes.txt");
        let judged = judge(&Scratch::url(&doc));
        assert_eq!(judged.verdict, Verdict::Ask);
        assert!(!judged.folder);
        let real = std::fs::canonicalize(&doc).unwrap();
        assert_eq!(judged.shown, shown_path(&real));
        assert!(!judged.shown.starts_with(r"\\?\"));
        assert!(admit(&Scratch::url(&doc), false).is_err());
        assert!(admit(&Scratch::url(&doc), true).is_ok());
        let folder = judge(&Scratch::url(&s.0));
        assert_eq!(folder.verdict, Verdict::Ask);
        assert!(folder.folder);
        // localhost is this machine.
        let local = Scratch::url(&doc).replacen("file:///", "file://localhost/", 1);
        assert_eq!(judge(&local).verdict, Verdict::Ask, "{local}");
    }

    #[test]
    fn a_file_link_to_nothing_is_refused() {
        let s = Scratch::new("none");
        assert!(refused(&Scratch::url(&s.0.join("missing.pdf"))));
    }

    #[test]
    fn what_is_not_a_url_or_too_long_is_refused() {
        assert!(refused(""));
        assert!(refused("example.com"));
        assert!(refused("/etc/passwd"));
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL_BYTES));
        assert!(refused(&long));
    }

    #[test]
    fn the_url_handed_on_is_in_its_normal_form() {
        assert_eq!(
            judge("https://example.com/a b").hand_on,
            "https://example.com/a%20b"
        );
    }
}
