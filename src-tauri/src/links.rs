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
//!   - the schemes of contract.json's `REFUSED_LINK_SCHEMES` (with their sources): script and inline
//!     documents, remote login and sessions, network file systems, and Windows' abused protocol handlers;
//!   - a scheme of one letter: a drive's path (`C:\...`) parsed as a URL;
//!   - a file: link to another machine (a host other than localhost, a UNC path in any spelling, a mapped
//!     network drive, a network mount on Linux and macOS: link_handlers.rs `mount_of`, asked before the
//!     target is touched), which would be reached with the user's credentials;
//!   - a file: link whose type is a program's (`PROGRAM_EXTENSIONS`), or whose handler runs code or connects
//!     somewhere (link_handlers.rs `runs_code`: the system is asked what would open it): either rule refuses;
//!     one no program is set to open; an app bundle; on macOS and Linux an executable file (not on file
//!     systems whose execute bits say nothing: FAT, exFAT, NTFS); a link in its path to another machine (each
//!     judged before it is followed, `follow_links`); or a target that is not there or does not answer in time
//!     (`JUDGE_WAIT`, judged off the window's thread, one stuck judgement at a time);
//! - any other scheme, and a file: link to a document or a folder, after Termpaper's own question, which
//!   shows the real path the link resolves to (symbolic links followed) and the program that opens it; that
//!   program is then launched itself (GIO's desktop entry, NSWorkspace's application), nothing choosing again.
//!
//! `link_check` judges for the question; `open_link` judges again before it opens, and refuses when what it
//! would open is not what the question showed, so a link not asked about is not opened. Only the app's own windows may call
//! either (`frontend_log::caller_allowed`, defence in depth behind what keeps frames from the IPC: the
//! capability is for the app's local pages only, frames' policies refuse the IPC protocol, WebView2
//! delivers no message from a frame, and Tauri gives its script to the main frame alone on macOS and Linux).
//!
//! In a dev-harness run the harness takes the link instead (`dev_harness::take_link`), so a check opens no
//! browser; it can let them through for a hand step.

use crate::link_handlers::{self, mount_of, Handler, Mount};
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
    /// The program that opens a file: link's target, as the question names it (when one is found).
    pub handler: Option<String>,
    /// What the system's handler is given.
    hand_on: String,
    /// The application a file: link opens with, as judged (macOS's bundle, Linux's desktop entry): it is
    /// launched itself, with the path, so nothing chooses again. None for the system's own choice.
    open_with: Option<String>,
}

/// The most of a link judged (the system's handlers take less: ShellExecute's limit is about 2 KiB for some).
pub const MAX_URL_BYTES: usize = 32 * 1024;

/// The schemes never opened (contract.json `REFUSED_LINK_SCHEMES`, with their sources).
pub fn refused_scheme(scheme: &str) -> bool {
    crate::contract::REFUSED_LINK_SCHEMES
        .split_whitespace()
        .any(|s| s == scheme)
}

/// How long a file: link's judgement may take (its target's place asked, resolved and its handler looked
/// up) before it is refused: a dead share or mount must not hold the question, nor the window.
pub const JUDGE_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// Files that run when opened, by extension (lower case, without the dot), on any platform, refused whatever
/// their handler: Windows' programs, scripts, installers, shortcuts, connections and disk images
/// (with PATHEXT's too, `program_type`); macOS's apps, installers and Terminal and Automator files; Linux's
/// desktop entries, AppImages and shell scripts; and the interpreters' scripts.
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
    "afploc",
    "ftploc",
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
    // Scripts, connections, configurations that fetch, disk images (web-links review, J1)
    "py",
    "pyw",
    "pyz",
    "pyc",
    "pl",
    "rb",
    "tcl",
    "php",
    "lua",
    "ahk",
    "au3",
    "rdp",
    "ica",
    "jnlp",
    "wsb",
    "theme",
    "themepack",
    "deskthemepack",
    "iso",
    "img",
    "vhd",
    "vhdx",
    "xll",
    "shortcut",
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

/// Whether `path`'s type is a program's (`PROGRAM_EXTENSIONS`, and on Windows PATHEXT's).
fn program_type(path: &Path) -> bool {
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
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            let ext = ext.to_ascii_lowercase();
            PROGRAM_EXTENSIONS.contains(&ext.as_str()) || pathext.contains(&ext)
        })
}

/// Whether `path` is an app bundle or inside one (an .app's own program, say).
fn in_bundle(path: &Path) -> bool {
    path.ancestors().any(|a| {
        a.extension().and_then(|e| e.to_str()).is_some_and(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "app" | "workflow" | "prefpane" | "pkg" | "mpkg"
            )
        })
    })
}

/// Whether a file's execute bit makes it a program: on macOS and Linux, where the file system keeps one.
fn executable(meta: &std::fs::Metadata, mount: Mount) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        mount != Mount::Foreign && meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        let _ = (meta, mount);
        false
    }
}

/// The path as the question shows it: Windows' verbatim prefix taken off.
fn shown_path(real: &Path) -> String {
    let text = real.to_string_lossy();
    text.strip_prefix(r"\\?\")
        .map(str::to_string)
        .unwrap_or_else(|| text.into_owned())
}

/// A file: link judged as allowed: the real path it resolves to, whether it is a folder, and the program
/// that opens it (when one is found).
#[derive(Debug)]
struct FileTarget {
    real: PathBuf,
    folder: bool,
    handler: Option<Handler>,
}

/// The most links (symbolic links, junctions) followed in one path, as the system's own limit is about.
const MAX_LINKS: usize = 40;

/// A link's target as read (`read_link`), judged as a path before anything follows it: Windows' NT and verbatim
/// prefixes taken off a local target (`\??\C:\...`, `\\?\C:\...`), and refused when it names another machine
/// (`UNC\...`, `\\server\...`, `\\?\UNC\...`, the network redirector's device) or lies on a network mount.
fn judge_link_target(target: &Path) -> Result<PathBuf, &'static str> {
    const REMOTE: &str = "it is on another machine";
    let text = target.to_string_lossy();
    let lower = text.replace('/', "\\").to_ascii_lowercase();
    if lower.contains("globalroot")
        || lower.contains("\\device\\mup")
        || lower.contains("\\device\\lanman")
    {
        return Err(REMOTE);
    }
    let stripped = text
        .strip_prefix(r"\??\")
        .or_else(|| text.strip_prefix(r"\\?\"))
        .unwrap_or(&text);
    let lower = stripped.to_ascii_lowercase();
    if lower.starts_with(r"unc\") || remote_path(stripped) {
        return Err(REMOTE);
    }
    let path = PathBuf::from(stripped);
    if path.is_absolute() && mount_of(&path) == Mount::Remote {
        return Err(REMOTE);
    }
    Ok(path)
}

/// `path` with every link in it followed by hand, one component at a time (`symlink_metadata`, which does not
/// follow, then `read_link`), each target judged before it is followed (`judge_link_target`): so a local
/// link or junction to another machine is refused without anything opening it, where `canonicalize` would
/// have connected first.
fn follow_links(path: &Path) -> Result<PathBuf, &'static str> {
    use std::path::Component;
    let mut links = 0;
    let mut pending: Vec<std::ffi::OsString> = Vec::new();
    let mut resolved = PathBuf::new();
    let push_all = |p: &Path, pending: &mut Vec<std::ffi::OsString>| {
        let mut parts: Vec<std::ffi::OsString> = p
            .components()
            .map(|c| c.as_os_str().to_os_string())
            .collect();
        parts.reverse();
        pending.extend(parts);
    };
    push_all(path, &mut pending);
    while let Some(part) = pending.pop() {
        let component = Path::new(&part).components().next();
        match component {
            Some(Component::Prefix(_)) | Some(Component::RootDir) => {
                resolved.push(&part);
                continue;
            }
            Some(Component::CurDir) | None => continue,
            Some(Component::ParentDir) => {
                resolved.pop();
                continue;
            }
            Some(Component::Normal(_)) => {}
        }
        let next = resolved.join(&part);
        let Ok(meta) = std::fs::symlink_metadata(&next) else {
            return Err("it is not there");
        };
        if !meta.file_type().is_symlink() {
            resolved = next;
            continue;
        }
        links += 1;
        if links > MAX_LINKS {
            return Err("it is not there");
        }
        let target = std::fs::read_link(&next).map_err(|_| "it is not there")?;
        let target = judge_link_target(&target)?;
        // The rest of the path, after the target's own parts.
        if target.is_absolute() {
            resolved = PathBuf::new();
        }
        let mut rest: Vec<std::ffi::OsString> = Vec::new();
        push_all(&target, &mut rest);
        pending.extend(rest);
    }
    Ok(resolved)
}

/// The judging threads that did not finish in time (stuck on a dead share or mount): while one is, the next
/// file: link is refused at once rather than start another.
static STUCK_JUDGES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A file: link judged: what it opens, or why it is refused. Nothing on another machine is touched: the
/// path's place is asked first (`mount_of`), each link in it is judged before it is followed
/// (`follow_links`), and the resolved path is asked again. Refused when either rule says code runs or
/// something is reached: its type is a program's (`program_type`), or its handler runs code
/// (`runs_code`; Explorer may open a .zip or .cab, as the folder it is); and when no program is set to open
/// it (the system would ask, or choose by rules of its own).
fn judge_file(text: &str, url: &tauri::Url) -> Result<FileTarget, &'static str> {
    const REMOTE: &str = "it is on another machine";
    // As written: four slashes or more (in any spelling) before the path are a UNC path, whatever the
    // parser makes of them.
    let written = percent_decoded(text.get(5..).unwrap_or("")).replace('\\', "/");
    if written.starts_with("////") {
        return Err(REMOTE);
    }
    match url.host_str() {
        None | Some("") => {}
        Some(host) if host.eq_ignore_ascii_case("localhost") => {}
        Some(_) => return Err(REMOTE),
    }
    if remote_path(&percent_decoded(url.path())) {
        return Err(REMOTE);
    }
    let path = url.to_file_path().map_err(|()| "it is not a local path")?;
    if mount_of(&path) == Mount::Remote {
        return Err(REMOTE);
    }
    let followed = follow_links(&path)?;
    if mount_of(&followed) == Mount::Remote {
        return Err(REMOTE);
    }
    let real = std::fs::canonicalize(&followed).map_err(|_| "it is not there")?;
    // A mapped or network drive resolves to its share: another machine too.
    if remote_path(&shown_path(&real))
        || real
            .to_string_lossy()
            .to_ascii_lowercase()
            .starts_with(r"\\?\unc\")
    {
        return Err(REMOTE);
    }
    let mount = mount_of(&real);
    if mount == Mount::Remote {
        return Err(REMOTE);
    }
    let meta = std::fs::metadata(&real).map_err(|_| "it is not there")?;
    let folder = meta.is_dir();
    if in_bundle(&real) || executable(&meta, mount) || (!folder && program_type(&real)) {
        return Err("it is a program or a script");
    }
    let handler = link_handlers::handler_for(&real, folder)?;
    let archive = real
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "zip" | "cab"));
    match &handler {
        Some(h) if h.program == "explorer" && archive => {}
        Some(h) if link_handlers::runs_code(h) => {
            return Err("it opens with a program that runs code or reaches another machine")
        }
        Some(_) => {}
        None => return Err("no program is set to open it"),
    }
    Ok(FileTarget {
        real,
        folder,
        handler,
    })
}

/// `judge_file` off the caller's thread, refused if it takes longer than `JUDGE_WAIT` (a dead share or
/// mount; its thread is left to finish on its own, and while it is stuck the next link is refused at once).
fn judge_file_bounded(text: &str, url: &tauri::Url) -> Result<FileTarget, &'static str> {
    let (text, url) = (text.to_string(), url.clone());
    bounded(&STUCK_JUDGES, JUDGE_WAIT, move || judge_file(&text, &url))
}

/// `work` on a thread of its own, given `wait` to finish: past it, refused, and counted in `stuck` until it
/// does finish; while any is, new work is refused at once (one stuck thread, not one per click).
fn bounded<T: Send + 'static>(
    stuck: &'static std::sync::atomic::AtomicUsize,
    wait: std::time::Duration,
    work: impl FnOnce() -> Result<T, &'static str> + Send + 'static,
) -> Result<T, &'static str> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    const LATE: &str = "its place did not answer in time";
    if stuck.load(Ordering::SeqCst) > 0 {
        return Err(LATE);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let late = Arc::new(AtomicBool::new(false));
    let late_here = late.clone();
    std::thread::Builder::new()
        .name("judge-link".into())
        .spawn(move || {
            let done = work();
            // Counted stuck by the caller once it gave up: no longer, now it is done.
            if late_here.swap(true, Ordering::SeqCst) {
                stuck.fetch_sub(1, Ordering::SeqCst);
            }
            let _ = tx.send(done);
        })
        .map_err(|_| "it could not be judged")?;
    match rx.recv_timeout(wait) {
        Ok(done) => done,
        Err(_) => {
            // Stuck, unless it finished just now.
            if !late.swap(true, Ordering::SeqCst) {
                stuck.fetch_add(1, Ordering::SeqCst);
            }
            Err(LATE)
        }
    }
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
        handler: None,
        open_with: None,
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
            handler: None,
            open_with: None,
        },
        "mailto" => {
            let url = without_attachments(&url);
            Judged {
                verdict: Verdict::Open,
                shown: url.to_string(),
                hand_on: url.to_string(),
                scheme,
                folder: false,
                handler: None,
                open_with: None,
            }
        }
        s if s.len() == 1 => refused(&scheme, "it is a drive's path, not a link"),
        s if refused_scheme(s) => refused(
            &scheme,
            "it runs script, reaches another machine, or its handler has been used to run programs",
        ),
        "file" => match judge_file_bounded(&text, &url) {
            Ok(FileTarget {
                real,
                folder,
                handler,
            }) => Judged {
                verdict: Verdict::Ask,
                shown: shown_path(&real),
                open_with: handler.as_ref().and_then(|h| h.app.clone()),
                handler: handler.map(|h| h.shown),
                // The path: Windows' ShellExecute is given it, and elsewhere the judged application.
                hand_on: shown_path(&real),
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
            handler: None,
            open_with: None,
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

/// `judge` on a blocking thread, so the window's thread never waits on a file system (a file: link's
/// judgement is bounded by `JUDGE_WAIT` besides).
async fn judged(url: String) -> Result<Judged, String> {
    tauri::async_runtime::spawn_blocking(move || judge(&url))
        .await
        .map_err(|e| e.to_string())
}

/// What the question before a link shows (src/links.ts): what becomes of it (`open`, `ask` or `refuse`,
/// a refusal logged), its scheme, what to show (the URL, or a file: link's real path), whether that is a
/// folder, and the program that opens it (`handler`, when one is found).
#[tauri::command]
pub async fn link_check(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
    url: String,
) -> Result<serde_json::Value, String> {
    from_app(&window, &request)?;
    let judged = judged(url).await?;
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
        "handler": judged.handler,
    }))
}

/// Whether a link `judged` again may be opened now: one asked about only once the user said Open (`asked`),
/// and only when it would open what the question showed (`shown`); why not, otherwise.
pub fn admit(judged: &Judged, asked: bool, shown: Option<&str>) -> Result<(), String> {
    match judged.verdict {
        Verdict::Refuse(why) => Err(format!("a {}: link is never opened: {why}", judged.scheme)),
        Verdict::Ask if !asked => Err(format!(
            "a {}: link is opened only once the user said so",
            judged.scheme
        )),
        Verdict::Ask if shown != Some(judged.shown.as_str()) => Err(format!(
            "a {}: link no longer opens what the question showed",
            judged.scheme
        )),
        _ => Ok(()),
    }
}

/// Opens a link with the system's handler for its scheme (src/links.ts), judged again first: one asked
/// about must still open what the question showed (`shown`, as link_check gave it). Returns once it is
/// handed on; a handler that fails is logged.
#[tauri::command]
pub async fn open_link(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
    url: String,
    asked: bool,
    shown: Option<String>,
) -> Result<(), String> {
    from_app(&window, &request)?;
    let judged = judged(url.clone()).await?;
    log_refusal(&window, &judged);
    admit(&judged, asked, shown.as_deref()).inspect_err(|why| {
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
    let with = judged.open_with;
    let label = window.label().to_string();
    // Off the main thread: a handler may take its time to start (and ShellExecute wants COM of its own).
    std::thread::Builder::new()
        .name("open-link".into())
        .spawn(move || {
            let opened = match with {
                #[cfg(not(windows))]
                Some(app) => link_handlers::open_with(Path::new(&given), &app),
                _ => system_open(&given),
            };
            if let Err(e) = opened {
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
        let j = judge(url);
        matches!(j.verdict, Verdict::Refuse(_))
            && admit(&j, true, Some(&j.shown)).is_err()
            && admit(&j, false, None).is_err()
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
            assert!(admit(&judge(url), false, None).is_ok(), "{url}");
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
            "tel:+15551234",
            "zoommtg://x",
            "slack://open",
        ] {
            let j = judge(url);
            assert_eq!(j.verdict, Verdict::Ask, "{url}");
            assert!(admit(&j, false, None).is_err(), "{url}");
            assert!(admit(&j, true, Some(&j.shown)).is_ok(), "{url}");
            // Open opens only what the question showed.
            assert!(
                admit(&j, true, Some("vscode://file/other")).is_err(),
                "{url}"
            );
            assert!(admit(&j, true, None).is_err(), "{url}");
        }
    }

    #[test]
    fn remote_login_sessions_and_network_file_systems_are_refused() {
        for url in [
            "ssh://host",
            "SSH://user@host:22",
            "telnet://host",
            "rdp://full%20address=s:attacker.example",
            "ms-rd:subscribe?url=https://attacker.example",
            "vnc://host",
            "smb://attacker.example/share",
            "cifs://host/share",
            "afp://host/share",
            "nfs://host/export",
            "dav://host/x",
            "davs://host/x",
            "webdav://host/x",
            "ftp://host/x",
            "ftps://host/x",
            "sftp://host/x",
            "fish://host/x",
            "jnlp://host/app.jnlp",
            "jnlps://host/app.jnlp",
            "steam://run/123",
        ] {
            assert!(refused(url), "{url}");
        }
    }

    #[test]
    fn the_refused_schemes_are_one_list_for_both_sides() {
        // src/links.ts reads the same constant (src/generated/contract.ts), so the two cannot drift; the
        // owner's named schemes are in it.
        for scheme in [
            "javascript",
            "vbscript",
            "data",
            "ssh",
            "telnet",
            "rdp",
            "ms-rd",
            "vnc",
            "smb",
            "cifs",
            "afp",
            "nfs",
            "dav",
            "davs",
            "webdav",
            "ftp",
            "ftps",
            "sftp",
            "fish",
            "jnlp",
            "jnlps",
            "steam",
            "ms-msdt",
            "search-ms",
            "search",
            "ms-officecmd",
            "ms-cxh",
        ] {
            assert!(refused_scheme(scheme), "{scheme}");
        }
        for scheme in ["http", "https", "mailto", "file", "vscode", "tel"] {
            assert!(!refused_scheme(scheme), "{scheme}");
        }
        let generated = include_str!("../../src/generated/contract.ts");
        assert!(generated.contains(&format!(
            "export const REFUSED_LINK_SCHEMES = {:?};",
            crate::contract::REFUSED_LINK_SCHEMES
        )));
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
    fn where_no_handler_is_found_a_program_s_type_is_refused() {
        for name in [
            "tool.exe",
            "Tool.EXE",
            "run.bat",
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
            "x.py",
            "x.pyw",
            "x.rdp",
            "x.ica",
            "x.jnlp",
            "x.wsb",
            "x.theme",
            "x.iso",
            "x.vhdx",
            "x.xll",
            "x.ahk",
            "x.shortcut",
        ] {
            assert!(program_type(Path::new(name)), "{name}");
        }
        for name in [
            "notes.txt",
            "report.pdf",
            "photo.JPG",
            "song.mp3",
            "sheet.xlsx",
            "README",
        ] {
            assert!(!program_type(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn a_file_link_to_a_program_is_refused() {
        let s = Scratch::new("programs");
        for name in [
            "tool.exe",
            "Tool.EXE",
            "x.msi",
            "x.scr",
            "x.AppImage",
            "x.command",
        ] {
            let url = Scratch::url(&s.file(name));
            assert!(refused(&url), "{name}");
            // Percent-encoded, the same.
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

    #[cfg(windows)]
    #[test]
    fn on_windows_a_file_whose_handler_runs_code_is_refused() {
        let s = Scratch::new("handlers");
        // Windows' own associations: the file is its own program, cmd, the script host, Registry Editor.
        // The handler rule alone (their types are refused before it too).
        for name in ["x.bat", "x.cmd", "x.vbs", "x.reg", "x.exe"] {
            let path = std::fs::canonicalize(s.file(name)).unwrap();
            let handler = link_handlers::handler_for(&path, false).unwrap();
            assert!(
                handler.as_ref().is_some_and(link_handlers::runs_code),
                "{name}: {handler:?}"
            );
            assert!(refused(&Scratch::url(&path)), "{name}");
        }
        // A document's handler does not.
        let doc = std::fs::canonicalize(s.file("notes.txt")).unwrap();
        let handler = link_handlers::handler_for(&doc, false).unwrap();
        assert!(
            handler
                .as_ref()
                .is_some_and(|h| !link_handlers::runs_code(h)),
            "{handler:?}"
        );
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
        let real = std::fs::canonicalize(&doc).unwrap();
        // A machine with no program for text (WSL's) refuses it: nothing would open it but another's choice.
        if link_handlers::handler_for(&real, false) == Ok(None) {
            assert_eq!(
                judged.verdict,
                Verdict::Refuse("no program is set to open it")
            );
            eprintln!("SKIPPED the rest: no program here opens a .txt");
            return;
        }
        assert_eq!(judged.verdict, Verdict::Ask);
        assert!(!judged.folder);
        assert_eq!(judged.shown, shown_path(&real));
        assert!(!judged.shown.starts_with(r"\\?\"));
        assert!(admit(&judged, false, None).is_err());
        assert!(admit(&judged, true, Some(&judged.shown)).is_ok());
        // A question that showed another path does not open this one.
        assert!(admit(&judged, true, Some("C:\\Users\\me\\other.txt")).is_err());
        let folder = judge(&Scratch::url(&s.0));
        assert_eq!(folder.verdict, Verdict::Ask);
        assert!(folder.folder);
        // localhost is this machine.
        let local = Scratch::url(&doc).replacen("file:///", "file://localhost/", 1);
        assert_eq!(judge(&local).verdict, Verdict::Ask, "{local}");
    }

    #[test]
    fn a_program_s_type_is_refused_whatever_its_handler() {
        // The type rule and the handler rule both refuse: a .js, .sh or .xll that some editor or Office opens
        // is still refused (L1), and so are .webloc and .inetloc, whose handler opens the address inside.
        let s = Scratch::new("types");
        for name in [
            "x.js",
            "x.sh",
            "x.xll",
            "x.xbap",
            "x.webloc",
            "x.inetloc",
            "x.fileloc",
            "x.afploc",
            "x.ftploc",
        ] {
            assert_eq!(
                judge(&Scratch::url(&s.file(name))).verdict,
                Verdict::Refuse("it is a program or a script"),
                "{name}"
            );
        }
    }

    #[test]
    fn one_stuck_judgement_refuses_the_next_at_once_until_it_ends() {
        use std::sync::atomic::AtomicUsize;
        use std::time::{Duration, Instant};
        static STUCK: AtomicUsize = AtomicUsize::new(0);
        let (release, wait_for_release) = std::sync::mpsc::channel::<()>();
        let stuck = bounded(&STUCK, Duration::from_millis(50), move || {
            let _ = wait_for_release.recv();
            Ok(1)
        });
        assert_eq!(stuck, Err("its place did not answer in time"));
        let t = Instant::now();
        let next = bounded(&STUCK, Duration::from_secs(5), || Ok(2));
        assert_eq!(next, Err("its place did not answer in time"));
        assert!(t.elapsed() < Duration::from_secs(1), "the next waited");
        release.send(()).unwrap();
        let t = Instant::now();
        while STUCK.load(std::sync::atomic::Ordering::SeqCst) > 0
            && t.elapsed() < Duration::from_secs(5)
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(bounded(&STUCK, Duration::from_secs(5), || Ok(3)), Ok(3));
    }

    #[test]
    fn a_link_to_another_machine_is_refused_before_anything_follows_it() {
        // Judged as read, before it is followed: no part of the path past the link is opened (no SMB).
        for target in [
            r"\\127.0.0.1\x",
            r"\??\UNC\127.0.0.1\x",
            r"\\?\UNC\127.0.0.1\x",
            r"\\?\GLOBALROOT\Device\Mup\127.0.0.1\x",
            "//127.0.0.1/x",
        ] {
            assert_eq!(
                judge_link_target(Path::new(target)),
                Err("it is on another machine"),
                "{target}"
            );
        }
        // A local junction's target (NT and verbatim spellings) is followed.
        assert_eq!(
            judge_link_target(Path::new(r"\??\C:\Users\me")),
            Ok(PathBuf::from(r"C:\Users\me"))
        );
        assert_eq!(
            judge_link_target(Path::new(r"\\?\C:\Users\me")),
            Ok(PathBuf::from(r"C:\Users\me"))
        );
        assert_eq!(
            judge_link_target(Path::new("../docs")),
            Ok(PathBuf::from("../docs"))
        );
    }

    #[test]
    fn a_symbolic_link_to_another_machine_is_refused_without_following_it() {
        let s = Scratch::new("remote-link");
        let link = s.0.join("share");
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(r"\\127.0.0.1\x", &link);
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink("//127.0.0.1/x", &link);
        if let Err(e) = made {
            eprintln!("SKIPPED: no symbolic link could be made here ({e})");
            return;
        }
        let doc = link.join("report.pdf");
        assert_eq!(follow_links(&doc), Err("it is on another machine"));
        assert!(refused(&Scratch::url(&doc)));
    }

    #[cfg(windows)]
    #[test]
    fn a_local_junction_is_followed() {
        let s = Scratch::new("junction");
        let target = s.0.join("real");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("notes.txt"), "x").unwrap();
        let link = s.0.join("link");
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(&target)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        let followed = follow_links(&link.join("notes.txt")).unwrap();
        assert_eq!(
            std::fs::canonicalize(followed).unwrap(),
            std::fs::canonicalize(target.join("notes.txt")).unwrap()
        );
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
