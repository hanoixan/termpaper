//! The window's background webpage (Settings' Background type: Webpage): one sandboxed frame behind every
//! pane of the window (src/background-page.ts), whose document Termpaper serves through its own scheme,
//! `tpbg` (`http://tpbg.localhost` on Windows, `tpbg://localhost` elsewhere), under a token of the window's.
//!
//! - A local page (a path, or a `file:` URL) is served from its folder, and only from it: a request whose
//!   path leaves the folder (`..`, a drive, a link out of it) is refused.
//! - Network access off: the page's own document alone comes from where it is (its file, or for an
//!   `http(s)` URL fetched once by Termpaper), and it is served with Termpaper's policy: `connect-src
//!   'none'`, and every subresource from the page's own folder or `data:`/`blob:` only. A local page runs
//!   fully offline.
//! - Network access on: a local page is served with a policy that lets it reach the network as any page;
//!   an `http(s)` page loads from its site, in a frame of a small document of Termpaper's (`wrapper`), so
//!   the app's own policy opens its `frame-src` to this scheme alone.
//!
//! Every page runs sandboxed with no origin of its own (`allow-scripts` alone: no popups, no navigating the
//! window, no dialogs, no downloads), an `http(s)` page with network access on too. On Windows WebView2
//! gives every frame Tauri's IPC script and its key (self_test.rs), and Tauri takes a call from any frame
//! whose `Origin` it can read as a URL; a frame with no origin sends `Origin: null`, which it refuses. So a
//! page that may reach the network can never reach the app's commands; the cost is that a network page
//! keeps no cookies or storage of its own site's.
//!
//! Frames are kept to their documents by the engine guard (engine.rs): a frame may also go to the
//! window's background page (`frame_allowed`): its own URLs under its token, and with network access on,
//! the `http(s)` page's own host.
//!
//! What every page Termpaper serves itself gets (`RUNTIME`, before its own scripts): no menu, drag or selection of
//! its own (it never has the mouse or the keyboard anyway: the frame takes no pointer and is never
//! focused), its animations and media paused while the window is hidden, and its animations stopped at
//! `pagehide` (reference/designs/webkit-iframe-leaks.md, pattern 1).

use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::http::{header, Request, Response, StatusCode};

/// The scheme the pages are served through.
pub const SCHEME: &str = "tpbg";

/// The largest document fetched from the network (network access off).
const MAX_FETCHED_BYTES: usize = 16 * 1024 * 1024;
/// The largest file served whole; larger ones are served in ranges (a video's), never read whole.
const MAX_WHOLE_BYTES: u64 = 256 * 1024 * 1024;
/// The largest range served at once.
const MAX_RANGE_BYTES: u64 = 16 * 1024 * 1024;
/// How long a fetch of a page's document may take.
const FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Where the scheme's URLs begin, as the engine names them.
pub fn base() -> &'static str {
    if cfg!(windows) {
        "http://tpbg.localhost"
    } else {
        "tpbg://localhost"
    }
}

/// What a window's page is served from.
#[derive(Debug, Clone, PartialEq)]
enum Source {
    /// A local page: its folder (canonical), and its document's path in it.
    Folder { root: PathBuf, document: String },
    /// An `http(s)` page's document, fetched once (network access off): served alone.
    Fetched {
        body: Vec<u8>,
        content_type: String,
        document: String,
    },
    /// An `http(s)` page loaded as itself (network access on), in Termpaper's wrapper document.
    Wrapper { url: tauri::Url },
}

#[derive(Debug, Clone)]
struct Page {
    token: String,
    network: bool,
    source: Source,
}

/// Each window's page, by window label.
fn pages() -> &'static Mutex<HashMap<String, Page>> {
    static PAGES: OnceLock<Mutex<HashMap<String, Page>>> = OnceLock::new();
    PAGES.get_or_init(Default::default)
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<String, Page>> {
    pages().lock().unwrap_or_else(|e| e.into_inner())
}

/// Where the setting's text says the page is.
#[derive(Debug, PartialEq)]
enum Location {
    Local {
        path: PathBuf,
        query: Option<String>,
    },
    Remote(tauri::Url),
}

/// The setting's text read as a page's place: an `http(s)` URL, a `file:` URL, or an absolute path (quotes
/// around it, as a copied path has, taken off).
fn locate(text: &str) -> Result<Location, String> {
    let text = text.trim();
    let text = text
        .strip_prefix('"')
        .and_then(|t| t.strip_suffix('"'))
        .unwrap_or(text)
        .trim();
    if text.is_empty() {
        return Err("no page given".into());
    }
    let lower = text.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let url = tauri::Url::parse(text).map_err(|e| format!("not a URL ({e}): {text}"))?;
        if url.host_str().is_none_or(str::is_empty) {
            return Err(format!("a URL with no host: {text}"));
        }
        return Ok(Location::Remote(url));
    }
    if lower.starts_with("file:") {
        let url = tauri::Url::parse(text).map_err(|e| format!("not a URL ({e}): {text}"))?;
        let path = url
            .to_file_path()
            .map_err(|_| format!("not a local file: {text}"))?;
        return Ok(Location::Local {
            path,
            query: url.query().map(str::to_string),
        });
    }
    if lower.contains("://") {
        return Err(format!("only a local page or an http(s) one: {text}"));
    }
    let path = PathBuf::from(text);
    if !path.is_absolute() {
        return Err(format!("not a full path: {text}"));
    }
    Ok(Location::Local { path, query: None })
}

/// `text` with every character a URL path segment cannot hold as it is percent-encoded.
fn encode_segment(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// A URL path's percent-escapes decoded; None when they do not make UTF-8.
fn decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The file `rest` (a request's path after its token, still percent-encoded) names in `root` (canonical),
/// or None: a path that leaves the folder by any means (`..`, `.`, a backslash, a drive or stream's colon,
/// a NUL, a link to outside it) names nothing.
fn resolve(root: &Path, rest: &str) -> Option<PathBuf> {
    let decoded = decode(rest)?;
    if decoded.is_empty() {
        return None;
    }
    let mut path = root.to_path_buf();
    for segment in decoded.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.contains(['\\', ':', '\0'])
        {
            return None;
        }
        path.push(segment);
    }
    let real = std::fs::canonicalize(&path).ok()?;
    (real.starts_with(root) && real.is_file()).then_some(real)
}

/// A file's type, by its extension.
fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "xhtml" => "application/xhtml+xml",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "ogg" | "oga" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        _ => "application/octet-stream",
    }
}

fn is_html(content_type: &str) -> bool {
    let t = content_type.to_ascii_lowercase();
    t.starts_with("text/html") || t.starts_with("application/xhtml+xml")
}

/// The page's own place in the scheme: what its policy lets it load from.
fn own(token: &str) -> String {
    format!("{}/{token}/", base())
}

/// The policy of a page served with network access off: its own folder, `data:` and `blob:`, and nothing
/// from the network (no fetch, socket or beacon at all: `connect-src 'none'`).
fn offline_policy(token: &str) -> String {
    let own = own(token);
    format!(
        "default-src 'none'; script-src {own} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; \
         style-src {own} 'unsafe-inline'; img-src {own} data: blob:; font-src {own} data:; \
         media-src {own} data: blob:; worker-src {own} blob:; frame-src {own}; connect-src 'none'; \
         object-src 'none'; form-action 'none'; base-uri 'none'"
    )
}

/// The policy of a local page with network access on: what any page may load, from anywhere.
fn online_policy(token: &str) -> String {
    let own = own(token);
    format!(
        "default-src {own} http: https: ws: wss: data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; \
         object-src 'none'; form-action 'none'"
    )
}

/// The policy of the wrapper document: no script of its own, and its one frame from the page's host.
fn wrapper_policy(url: &tauri::Url) -> String {
    let host = url.host_str().unwrap_or("");
    let at = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    };
    format!("default-src 'none'; style-src 'unsafe-inline'; frame-src http://{at} https://{at}")
}

fn escape_attribute(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Termpaper's document around an `http(s)` page loaded from its site: the page fills it, sandboxed as the
/// wrapper is (see the module's notes).
fn wrapper(url: &tauri::Url) -> Vec<u8> {
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>html,body{{margin:0;width:100%;height:100%;\
         overflow:hidden;background:transparent}}iframe{{display:block;border:0;width:100%;height:100%}}</style>\
         </head><body><iframe src=\"{}\" sandbox=\"allow-scripts\" referrerpolicy=\"no-referrer\" \
         tabindex=\"-1\"></iframe></body></html>",
        escape_attribute(url.as_str())
    )
    .into_bytes()
}

/// What every page Termpaper serves runs first (see the module's notes).
const RUNTIME: &str = r#"<script>(() => {
  const off = (e) => e.preventDefault();
  for (const t of ['contextmenu', 'dragstart', 'selectstart', 'auxclick']) addEventListener(t, off, true);
  const plain = document.createElement('style');
  plain.textContent = '*{user-select:none!important;-webkit-user-select:none!important;-webkit-user-drag:none!important}';
  document.documentElement.appendChild(plain);
  const still = document.createElement('style');
  still.textContent = '*,*::before,*::after{animation-play-state:paused!important;transition:none!important}';
  const playing = new Set();
  const hide = () => {
    try {
      document.documentElement.appendChild(still);
      for (const m of document.querySelectorAll('video,audio')) if (!m.paused) { playing.add(m); m.pause(); }
    } catch (e) {}
  };
  const show = () => {
    still.remove();
    for (const m of playing) m.play().catch(() => {});
    playing.clear();
  };
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? hide() : show()));
  if (document.visibilityState === 'hidden') hide();
  // The window minimised or shown again, as Termpaper's page tells it (WebView2 keeps a minimised page visible).
  addEventListener('message', (e) => {
    if (e.source !== window.parent || !e.data) return;
    if (e.data.termpaperBackground === 'hide') hide();
    else if (e.data.termpaperBackground === 'show' && document.visibilityState !== 'hidden') show();
  });
  addEventListener('pagehide', () => {
    try {
      if (document.getAnimations) for (const a of document.getAnimations()) a.cancel();
      const gone = document.createElement('style');
      gone.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}';
      document.documentElement.appendChild(gone);
    } catch (e) {}
  });
})();</script>"#;

/// Where in `lower` (a document's text, lower-cased) the tag `name` ends, past its `>`.
fn after_tag(lower: &str, name: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(at) = lower[from..].find(name) {
        let start = from + at;
        let next = lower.as_bytes().get(start + name.len()).copied();
        if matches!(next, Some(b'>' | b' ' | b'\t' | b'\n' | b'\r' | b'/')) {
            return lower[start..].find('>').map(|end| start + end + 1);
        }
        from = start + name.len();
    }
    None
}

/// `html` with `RUNTIME` first in its head (or after its `<html>`, or its doctype, or at its start).
fn with_runtime(html: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(html);
    let lower = text.to_ascii_lowercase();
    let at = after_tag(&lower, "<head")
        .or_else(|| after_tag(&lower, "<html"))
        .or_else(|| {
            let start = lower.trim_start();
            let skipped = lower.len() - start.len();
            start
                .starts_with("<!doctype")
                .then(|| start.find('>').map(|e| skipped + e + 1))
                .flatten()
        })
        .unwrap_or(0);
    let mut out = Vec::with_capacity(text.len() + RUNTIME.len());
    out.extend_from_slice(text[..at].as_bytes());
    out.extend_from_slice(RUNTIME.as_bytes());
    out.extend_from_slice(text[at..].as_bytes());
    out
}

fn plain(status: StatusCode, text: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(text.as_bytes().to_vec())
        .expect("a plain response")
}

/// A requested byte range: `bytes=a-b`, `bytes=a-` or `bytes=-n`, within `len`; None for any other.
fn range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let (start, end) = match (a.trim(), b.trim()) {
        ("", n) => {
            let n: u64 = n.parse().ok()?;
            (len.saturating_sub(n), len - 1)
        }
        (a, "") => (a.parse().ok()?, len - 1),
        (a, b) => (a.parse().ok()?, b.parse::<u64>().ok()?.min(len - 1)),
    };
    (start <= end && start < len).then_some((start, end.min(start + MAX_RANGE_BYTES - 1)))
}

/// The headers every response from the scheme has: its type, its policy for an HTML document, and no caching.
fn headed(
    status: StatusCode,
    content_type: &str,
    policy: Option<&str>,
) -> tauri::http::response::Builder {
    let mut b = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        // The page's frame has no origin of its own (sandboxed): its module scripts and fonts are CORS loads.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if let Some(policy) = policy {
        b = b.header("Content-Security-Policy", policy);
    }
    b
}

/// A local page's file `rest` (its path after the token), with its range when asked for one.
fn serve_file(
    page: &Page,
    root: &Path,
    rest: &str,
    range_header: Option<&str>,
) -> Response<Vec<u8>> {
    let Some(path) = resolve(root, rest) else {
        return plain(StatusCode::NOT_FOUND, "Not found");
    };
    let kind = content_type(&path.to_string_lossy());
    let policy = if page.network {
        online_policy(&page.token)
    } else {
        offline_policy(&page.token)
    };
    let Ok(mut file) = std::fs::File::open(&path) else {
        return plain(StatusCode::NOT_FOUND, "Not found");
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if !is_html(kind) {
        if let Some((start, end)) = range_header.and_then(|r| range(r, len)) {
            let mut body = vec![0; (end - start + 1) as usize];
            if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut body).is_err() {
                return plain(StatusCode::INTERNAL_SERVER_ERROR, "Could not read the file");
            }
            return headed(StatusCode::PARTIAL_CONTENT, kind, None)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .body(body)
                .expect("a range response");
        }
    }
    if len > MAX_WHOLE_BYTES {
        return plain(StatusCode::PAYLOAD_TOO_LARGE, "Too large to serve whole");
    }
    let mut body = Vec::with_capacity(len as usize);
    if file.read_to_end(&mut body).is_err() {
        return plain(StatusCode::INTERNAL_SERVER_ERROR, "Could not read the file");
    }
    if is_html(kind) {
        return headed(StatusCode::OK, kind, Some(&policy))
            .body(with_runtime(&body))
            .expect("a page response");
    }
    headed(StatusCode::OK, kind, None)
        .header(header::ACCEPT_RANGES, "bytes")
        .body(body)
        .expect("a file response")
}

/// The scheme's answer to window `label`'s request for `path` (the URL's path).
fn respond(label: &str, path: &str, range_header: Option<&str>) -> Response<Vec<u8>> {
    let path = path.strip_prefix('/').unwrap_or(path);
    let (token, rest) = path.split_once('/').unwrap_or((path, ""));
    let page = {
        let pages = lock();
        match pages.get(label) {
            Some(p) if !token.is_empty() && p.token == token => p.clone(),
            _ => return plain(StatusCode::NOT_FOUND, "Not found"),
        }
    };
    match &page.source {
        Source::Folder { root, .. } => serve_file(&page, root, rest, range_header),
        Source::Fetched {
            body,
            content_type,
            document,
        } => {
            if decode(rest).as_deref() != Some(document.as_str()) {
                return plain(StatusCode::NOT_FOUND, "Not found");
            }
            headed(
                StatusCode::OK,
                content_type,
                Some(&offline_policy(&page.token)),
            )
            .body(with_runtime(body))
            .expect("a page response")
        }
        Source::Wrapper { url } => {
            if !rest.is_empty() {
                return plain(StatusCode::NOT_FOUND, "Not found");
            }
            headed(
                StatusCode::OK,
                "text/html; charset=utf-8",
                Some(&wrapper_policy(url)),
            )
            .body(wrapper(url))
            .expect("a wrapper response")
        }
    }
}

/// The scheme's handler (lib.rs registers it): each request answered off the main thread.
pub fn handle<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let label = ctx.webview_label().to_string();
    let path = request.uri().path().to_string();
    let range_header = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    std::thread::spawn(move || responder.respond(respond(&label, &path, range_header.as_deref())));
}

/// Whether a frame of window `label` may go to `url` as its background page: one of its own URLs under its
/// token, or with network access on, a page of the `http(s)` page's own host.
pub fn frame_allowed(label: &str, url: &str) -> bool {
    let pages = lock();
    let Some(page) = pages.get(label) else {
        return false;
    };
    if url.starts_with(&own(&page.token)) {
        return true;
    }
    match (&page.source, page.network) {
        (Source::Wrapper { url: wanted }, true) => tauri::Url::parse(url).is_ok_and(|u| {
            // Its host, by http or https (a redirect to https), at the port the setting names.
            matches!(u.scheme(), "http" | "https")
                && u.host_str() == wanted.host_str()
                && u.port() == wanted.port()
        }),
        _ => false,
    }
}

/// The window's page is gone with it.
pub fn forget(label: &str) {
    lock().remove(label);
}

/// What the frame is given: its URL.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    url: String,
}

fn token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// A local page: its folder and document, or why not.
fn local(path: &Path) -> Result<(PathBuf, String), String> {
    let real = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let real = if real.is_dir() {
        real.join("index.html")
    } else {
        real
    };
    if !real.is_file() {
        return Err(format!("not a file: {}", real.display()));
    }
    let root = real
        .parent()
        .ok_or_else(|| format!("no folder: {}", real.display()))?
        .to_path_buf();
    let document = real
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("not a file name: {}", real.display()))?
        .to_string();
    Ok((root, document))
}

/// An `http(s)` page's document, fetched once, up to MAX_FETCHED_BYTES: its body and type.
async fn fetch(url: &tauri::Url) -> Result<(Vec<u8>, String), String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent("Termpaper")
        .timeout(FETCH_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .get(url.as_str())
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url}: {}", response.status()));
    }
    let kind = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/html")
        .to_string();
    if !is_html(&kind) {
        return Err(format!("{url}: not a webpage ({kind})"));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| format!("{url}: {e}"))? {
        if body.len() + chunk.len() > MAX_FETCHED_BYTES {
            return Err(format!("{url}: larger than {MAX_FETCHED_BYTES} bytes"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok((body, kind))
}

/// Makes `source` (the setting's text) window `label`'s background page, in place of any before; what
/// its frame is given.
async fn open(label: &str, source: &str, network: bool) -> Result<Opened, String> {
    let token = token();
    let own = own(&token);
    let (source, url) = match locate(source)? {
        Location::Local { path, query } => {
            let (root, document) = local(&path)?;
            let query = query.map(|q| format!("?{q}")).unwrap_or_default();
            let url = format!("{own}{}{query}", encode_segment(&document));
            (Source::Folder { root, document }, url)
        }
        Location::Remote(remote) if network => (
            Source::Wrapper {
                url: remote.clone(),
            },
            own.clone(),
        ),
        Location::Remote(remote) => {
            let (body, content_type) = fetch(&remote).await?;
            let document = remote
                .path_segments()
                .and_then(|mut s| s.next_back())
                .filter(|s| !s.is_empty())
                .and_then(decode)
                .unwrap_or_else(|| "index.html".into());
            let query = remote.query().map(|q| format!("?{q}")).unwrap_or_default();
            let url = format!("{own}{}{query}", encode_segment(&document));
            (
                Source::Fetched {
                    body,
                    content_type,
                    document,
                },
                url,
            )
        }
    };
    lock().insert(
        label.to_string(),
        Page {
            token,
            network,
            source,
        },
    );
    Ok(Opened { url })
}

/// The window's background page, from Settings (`backgroundPageUrl`, `backgroundPageNetwork`): what its
/// frame is given (src/background-page.ts).
#[tauri::command]
pub async fn background_page_open(
    window: tauri::WebviewWindow,
    source: String,
    network: bool,
) -> Result<Opened, String> {
    let label = window.label().to_string();
    let opened = open(&label, &source, network).await;
    if let Err(e) = &opened {
        forget(&label);
        crate::applog::warn(&format!(
            "window {label}: the background page did not open: {e}"
        ));
    }
    opened
}

/// The window has no background page now (Background type: Image, or no URL).
#[tauri::command]
pub fn background_page_close(window: tauri::WebviewWindow) {
    forget(window.label());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("termpaper-bg-{}", token()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(
            dir.join("index.html"),
            "<!DOCTYPE html><html><head><title>t</title></head><body>hi</body></html>",
        )
        .unwrap();
        std::fs::write(dir.join("sub").join("a b.css"), "body{}").unwrap();
        std::fs::write(dir.join("video.webm"), (0..100u8).collect::<Vec<_>>()).unwrap();
        std::fs::canonicalize(dir).unwrap()
    }

    fn outside(root: &Path) -> PathBuf {
        let secret = root
            .parent()
            .unwrap()
            .join(format!("secret-{}.txt", token()));
        std::fs::write(&secret, "secret").unwrap();
        secret
    }

    #[test]
    fn a_page_is_a_url_a_file_url_or_a_full_path() {
        assert!(
            matches!(locate("https://example.com/a?b=1"), Ok(Location::Remote(u)) if u.query() == Some("b=1"))
        );
        assert!(matches!(
            locate("  HTTP://example.com "),
            Ok(Location::Remote(_))
        ));
        let full = if cfg!(windows) {
            r"C:\pages\bg.html"
        } else {
            "/pages/bg.html"
        };
        assert_eq!(
            locate(&format!("\"{full}\"")),
            Ok(Location::Local {
                path: PathBuf::from(full),
                query: None
            })
        );
        let file = if cfg!(windows) {
            "file:///C:/pages/bg.html?port=1"
        } else {
            "file:///pages/bg.html?port=1"
        };
        assert_eq!(
            locate(file),
            Ok(Location::Local {
                path: PathBuf::from(full),
                query: Some("port=1".into())
            })
        );
        assert!(locate("").is_err());
        assert!(locate("pages/bg.html").is_err());
        assert!(locate("ftp://example.com/").is_err());
        assert!(locate("javascript:alert(1)").is_err());
        assert!(locate("http://").is_err());
    }

    #[test]
    fn only_files_in_the_pages_folder_are_served() {
        let root = folder();
        let secret = outside(&root);
        let name = secret.file_name().unwrap().to_str().unwrap();
        assert_eq!(resolve(&root, "index.html"), Some(root.join("index.html")));
        assert_eq!(
            resolve(&root, "sub/a%20b.css"),
            Some(root.join("sub").join("a b.css"))
        );
        for escape in [
            format!("../{name}"),
            format!("%2e%2e/{name}"),
            format!("sub/../../{name}"),
            format!("sub%2f..%2f..%2f{name}"),
            format!("..%5c{name}"),
            format!("sub\\..\\..\\{name}"),
            secret.to_string_lossy().replace('\\', "/"),
            "C:/Windows/win.ini".into(),
            "/etc/passwd".into(),
            "./index.html".into(),
            "index.html%00.png".into(),
            "index.html::$DATA".into(),
            "sub".into(),
            "".into(),
            "%zz".into(),
        ] {
            assert_eq!(resolve(&root, &escape), None, "{escape}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_folder_is_not_followed() {
        let root = folder();
        let secret = outside(&root);
        std::os::unix::fs::symlink(&secret, root.join("link.txt")).unwrap();
        assert_eq!(resolve(&root, "link.txt"), None);
    }

    #[test]
    fn network_off_lets_nothing_reach_the_network() {
        let p = offline_policy("t0");
        assert!(p.contains("connect-src 'none'"));
        assert!(p.starts_with("default-src 'none';"));
        // Every source is the page's own folder, data: or blob: (or inline): no scheme or host of the network.
        for directive in p.split(';') {
            for source in directive.split_whitespace().skip(1) {
                assert!(
                    source == own("t0")
                        || ["data:", "blob:"].contains(&source)
                        || source.starts_with('\''),
                    "{source} in {directive}"
                );
            }
        }
        let on = online_policy("t0");
        assert!(on.contains("https:") && on.contains("wss:") && !on.contains("connect-src"));
    }

    #[test]
    fn the_runtime_comes_before_the_pages_own_scripts() {
        let page = with_runtime(
            b"<!DOCTYPE html><HTML lang=en><Head><script>own()</script></head></html>",
        );
        let text = String::from_utf8(page).unwrap();
        assert!(text.starts_with("<!DOCTYPE html><HTML lang=en><Head><script>(() =>"));
        assert!(text.find("own()").unwrap() > text.find("pagehide").unwrap());
        let bare = String::from_utf8(with_runtime(b"<!doctype html><p>hi")).unwrap();
        assert!(bare.starts_with("<!doctype html><script>"));
        let none = String::from_utf8(with_runtime(b"<p>hi")).unwrap();
        assert!(none.starts_with("<script>") && none.ends_with("<p>hi"));
        // <header> is not <head>.
        let header =
            String::from_utf8(with_runtime(b"<html><header>x</header><head></head>")).unwrap();
        assert!(header.starts_with("<html><header>x</header><head><script>"));
        let header = String::from_utf8(with_runtime(b"<html><body><header>x</header>")).unwrap();
        assert!(header.starts_with("<html><script>"));
    }

    #[test]
    fn ranges_are_read_as_asked_within_the_file() {
        assert_eq!(range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(range("bytes=90-", 100), Some((90, 99)));
        assert_eq!(range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(range("bytes=50-500", 100), Some((50, 99)));
        assert_eq!(range("bytes=100-", 100), None);
        assert_eq!(range("bytes=0-1,5-6", 100), None);
        assert_eq!(range("items=0-1", 100), None);
    }

    #[test]
    fn a_window_is_served_its_own_page_only() {
        let root = folder();
        let source = root.join("index.html");
        let opened =
            tauri::async_runtime::block_on(open("w-serve", &source.to_string_lossy(), false))
                .unwrap();
        let path = opened.url.strip_prefix(base()).unwrap().to_string();
        assert!(path.ends_with("/index.html"));
        let r = respond("w-serve", &path, None);
        assert_eq!(r.status(), StatusCode::OK);
        let policy = r
            .headers()
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(policy.contains("connect-src 'none'"));
        assert!(String::from_utf8_lossy(r.body()).contains("pagehide"));
        // Another window, or another token, gets nothing.
        assert_eq!(
            respond("w-other", &path, None).status(),
            StatusCode::NOT_FOUND
        );
        let token = path
            .trim_start_matches('/')
            .split('/')
            .next()
            .unwrap()
            .to_string();
        assert_eq!(
            respond("w-serve", "/nottoken/index.html", None).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            respond("w-serve", &format!("/{token}/../index.html"), None).status(),
            StatusCode::NOT_FOUND
        );
        // A range of a video.
        let r = respond(
            "w-serve",
            &format!("/{token}/video.webm"),
            Some("bytes=10-19"),
        );
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.body(), &(10..20u8).collect::<Vec<_>>());
        // Its frames may go to its own URLs; nothing else is let through for it.
        assert!(frame_allowed("w-serve", &opened.url));
        assert!(!frame_allowed("w-serve", "http://127.0.0.1:8000/"));
        assert!(!frame_allowed("w-other", &opened.url));
        // Opened again: the old token is gone.
        let again =
            tauri::async_runtime::block_on(open("w-serve", &source.to_string_lossy(), true))
                .unwrap();
        assert_eq!(
            respond("w-serve", &path, None).status(),
            StatusCode::NOT_FOUND
        );
        let r = respond("w-serve", again.url.strip_prefix(base()).unwrap(), None);
        let policy = r
            .headers()
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(policy.contains("https:"));
        forget("w-serve");
        assert!(!frame_allowed("w-serve", &again.url));
    }

    #[test]
    fn a_network_page_with_network_on_loads_as_itself_in_the_wrapper() {
        let opened = tauri::async_runtime::block_on(open(
            "w-wrap",
            "http://127.0.0.1:8123/page.html?x=1",
            true,
        ))
        .unwrap();
        let r = respond("w-wrap", opened.url.strip_prefix(base()).unwrap(), None);
        let body = String::from_utf8_lossy(r.body()).to_string();
        assert!(body.contains("src=\"http://127.0.0.1:8123/page.html?x=1\""));
        assert!(!body.contains("<script"));
        assert!(body.contains("sandbox=\"allow-scripts\" "));
        let policy = r
            .headers()
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert_eq!(policy, "default-src 'none'; style-src 'unsafe-inline'; frame-src http://127.0.0.1:8123 https://127.0.0.1:8123");
        assert!(frame_allowed(
            "w-wrap",
            "http://127.0.0.1:8123/page.html?x=1"
        ));
        assert!(frame_allowed("w-wrap", "http://127.0.0.1:8123/other"));
        assert!(!frame_allowed("w-wrap", "http://127.0.0.1:9999/"));
        assert!(!frame_allowed("w-wrap", "https://example.com/"));
        // Off, a network page is never let through.
        lock().get_mut("w-wrap").unwrap().network = false;
        assert!(!frame_allowed(
            "w-wrap",
            "http://127.0.0.1:8123/page.html?x=1"
        ));
        forget("w-wrap");
    }

    #[test]
    fn the_wrapper_escapes_its_url() {
        let url = tauri::Url::parse("https://example.com/a\"b<c>").unwrap();
        let body = String::from_utf8(wrapper(&url)).unwrap();
        assert!(!body.contains("a\"b"));
        assert!(!body.contains("<c>"));
    }
}
