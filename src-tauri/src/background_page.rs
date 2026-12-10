//! The window's background webpage (Settings' Background type: Webpage): one sandboxed frame behind every
//! pane of the window (src/background-page.ts), whose document Termpaper serves through its own scheme,
//! `tpbg` (`http://tpbg.localhost` on Windows, `tpbg://localhost` elsewhere), under a token of the window's.
//! A pane with a background of its own (Pane Settings' Background) has its own page, in its own frame,
//! kept here beside the window's under the pane's id (`slot`), with a token of its own, by the same rules.
//! The usage doc (docs/termpaper-usage.md, "Webpage backgrounds") says what a page can and cannot do.
//!
//! - A local page (a path, a `~/` path, or a `file:` URL) is served from its folder and the folders under
//!   it, and nothing else: a request whose path leaves the folder (`..`, a drive, a link or junction out of
//!   it) is refused, and so is any file or folder whose name starts with a dot (`.ssh`, `.git`). A page
//!   right in a drive's root, the home folder, Desktop, Documents or Downloads is refused: it would read
//!   everything there (`broad`).
//! - Network access off: the page's own document alone comes from where it is (its file, or for an
//!   `http(s)` URL fetched once by Termpaper), and every response of the page, whatever its type, carries
//!   Termpaper's policy (`offline_policy`): `connect-src 'none'`, no frames, every subresource from the
//!   page's folder, `data:` or `blob:`. Workers from the folder have the same policy (theirs is their
//!   response's), and a `blob:` worker its maker's. WebRTC, DNS prefetching and preconnects, which no
//!   policy governs, are turned off by other means (`RTC_OFF`, engine.rs, the `X-DNS-Prefetch-Control`
//!   header): docs/termpaper-usage.md has each platform's table.
//! - Network access on: a local page is served with a policy that lets it reach the network as any page;
//!   an `http(s)` page loads from its site, in a frame of a small document of Termpaper's (`wrapper`), so
//!   the app's own policy opens its `frame-src` to this scheme alone. The site's host, and the host its
//!   address redirects to (asked as the page opens), are the hosts its frame may go to.
//!
//! Every page runs sandboxed with no origin of its own (`allow-scripts` alone: no popups, no navigating the
//! window, no dialogs, no downloads), and every HTML response says so again in its policy (`sandbox
//! allow-scripts`), so one loaded as a window's own page is sandboxed too. On Windows WebView2 gives every
//! frame Tauri's IPC script and its key (self_test.rs), and Tauri takes a call from any frame whose
//! `Origin` it can read as a URL; a frame with no origin sends `Origin: null`, which it refuses. So a page
//! that may reach the network can never reach the app's commands; the cost is that a network page keeps no
//! cookies or storage of its own site's.
//!
//! Frames are kept to their documents by the engine guard (engine.rs): a frame may also go to the
//! window's background page (`frame_allowed`): its own URLs under its token, and with network access on,
//! the `http(s)` page's hosts.
//!
//! What every HTML page Termpaper serves itself gets first, right after its doctype (`RUNTIME_TAG`, a
//! script of this scheme's, `runtime`): no menu, drag or selection of its own (it never has the mouse or the
//! keyboard anyway: the frame takes no pointer and is never focused), its animations and media paused while
//! the window is hidden or minimized, its animations stopped at `pagehide`
//! (reference/designs/webkit-iframe-leaks.md, pattern 1), a word to the window once it has run (`ready`),
//! and with network access off, no WebRTC. It also gives the page `termpaperSound.listen`, through which a
//! page that reacts to sound is handed the system's spectrum and level (system_sound.rs) while Settings
//! lets it, and answers the window's `stats` (the frames it drew, its canvases' kinds, and what the page's
//! own `termpaperInfo` says), which the dev harness asks.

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
/// The largest file served whole; a larger one is served in ranges only (a video's), never read whole.
const MAX_WHOLE_BYTES: u64 = 32 * 1024 * 1024;
/// The largest range served at once.
const MAX_RANGE_BYTES: u64 = 8 * 1024 * 1024;
/// How many requests are answered at once (each holds up to MAX_WHOLE_BYTES): the rest wait their turn.
const AT_ONCE: usize = 4;
/// How long a fetch of a page's document, or of its address's redirects, may take.
const FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);
/// The path, after the token, of the runtime every HTML page is given.
const RUNTIME_PATH: &str = "__termpaper__/runtime.js";
/// The first letter of the token of a page with network access off (`frame_rtc_off`, `RTC_OFF`).
const OFFLINE_MARK: char = 'x';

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
    /// An `http(s)` page loaded from its site (network access on), in Termpaper's wrapper document; the
    /// hosts its frame may go to (its own, and the one its address redirects to), as `host[:port]`.
    Wrapper { url: tauri::Url, hosts: Vec<String> },
}

#[derive(Debug, Clone)]
struct Page {
    token: String,
    network: bool,
    source: Source,
    /// What its runtime starts with (`boot`): its quality, its settings' values and its seed, as JSON.
    boot: String,
}

/// Each window's page, by window label, and each of its panes' own (`slot`), and each one's generation:
/// every open and close counts it up, and an open that finishes after a later one began (or a close)
/// changes nothing.
#[derive(Default)]
struct Windows {
    pages: HashMap<String, Page>,
    generation: HashMap<String, u64>,
}

fn windows() -> &'static Mutex<Windows> {
    static WINDOWS: OnceLock<Mutex<Windows>> = OnceLock::new();
    WINDOWS.get_or_init(Default::default)
}

fn lock() -> std::sync::MutexGuard<'static, Windows> {
    crate::session::lock(windows())
}

/// What separates a window's label from a pane's id in a pane's slot.
const SLOT_MARK: char = '\u{1f}';

/// Where a page is kept: the window's own (`label`), or pane `pane`'s of the window. None for a pane id
/// that is not one (letters, digits, `-` and `_`, as layout.ts reads them).
fn slot(label: &str, pane: Option<&str>) -> Option<String> {
    match pane {
        None => Some(label.to_string()),
        Some(id)
            if !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') =>
        {
            Some(format!("{label}{SLOT_MARK}{id}"))
        }
        Some(_) => None,
    }
}

/// Whether `key` is window `label`'s slot, or one of its panes'.
fn of_window(key: &str, label: &str) -> bool {
    key.strip_prefix(label)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(SLOT_MARK))
}

impl Windows {
    /// A new generation for `label`: what an open begun now must still be when it finishes.
    fn next(&mut self, label: &str) -> u64 {
        let g = self.generation.entry(label.to_string()).or_insert(0);
        *g += 1;
        *g
    }

    fn current(&self, label: &str, generation: u64) -> bool {
        self.generation.get(label) == Some(&generation)
    }
}

/// Where the setting's text says the page is.
#[derive(Debug, PartialEq)]
pub(crate) enum Location {
    Local {
        path: PathBuf,
        query: Option<String>,
    },
    Remote(tauri::Url),
}

/// The setting's text read as a page's place: an `http(s)` URL, a `file:` URL, a `~/` path in `home`, or an
/// absolute path (quotes around it, as a copied path has, taken off).
pub(crate) fn locate(text: &str, home: Option<&Path>) -> Result<Location, String> {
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
    let in_home = text.strip_prefix("~/").or_else(|| text.strip_prefix("~\\"));
    let path = match (in_home, home) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(text),
    };
    if !path.is_absolute() {
        return Err(format!(
            "not a full path (a full path, ~/..., or a URL): {text}"
        ));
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

/// Whether a file or folder's name is a hidden one, never served (`.ssh`, `.git`, `.env`).
fn hidden(name: &str) -> bool {
    name.starts_with('.')
}

/// The file `rest` (a request's path after its token, still percent-encoded) names in `root` (canonical),
/// or None: a path that leaves the folder by any means (`..`, `.`, a backslash, a drive or stream's colon,
/// a NUL, a link or junction to outside it), or that goes through a hidden name, names nothing.
fn resolve(root: &Path, rest: &str) -> Option<PathBuf> {
    let decoded = decode(rest)?;
    if decoded.is_empty() {
        return None;
    }
    let mut path = root.to_path_buf();
    for segment in decoded.split('/') {
        if segment.is_empty() || hidden(segment) || segment.contains(['\\', ':', '\0']) {
            return None;
        }
        path.push(segment);
    }
    let real = std::fs::canonicalize(&path).ok()?;
    let inside = real.strip_prefix(root).ok()?;
    // A link inside the folder to a hidden one inside it is still hidden.
    if inside
        .components()
        .any(|c| c.as_os_str().to_str().is_none_or(hidden))
    {
        return None;
    }
    real.is_file().then_some(real)
}

/// A file's type, by its extension.
fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        // No charset: the page's own (its <meta charset>, or the engine's guess) stands.
        "html" | "htm" => "text/html",
        "xhtml" => "application/xhtml+xml",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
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
        "txt" => "text/plain",
        "xml" => "application/xml",
        _ => "application/octet-stream",
    }
}

fn is_html(content_type: &str) -> bool {
    content_type.to_ascii_lowercase().starts_with("text/html")
}

/// The page's own place in the scheme: what its policy lets it load from.
fn own(token: &str) -> String {
    format!("{}/{token}/", base())
}

/// The policy of every response of a page with network access off: its own folder, `data:` and `blob:`,
/// nothing from the network (no fetch, socket or beacon at all: `connect-src 'none'`), no frames at all,
/// and sandboxed with scripts alone wherever it is loaded.
fn offline_policy(token: &str) -> String {
    let own = own(token);
    format!(
        "default-src 'none'; script-src {own} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; \
         style-src {own} 'unsafe-inline'; img-src {own} data: blob:; font-src {own} data:; \
         media-src {own} data: blob:; worker-src {own} blob:; frame-src 'none'; child-src 'none'; \
         connect-src 'none'; manifest-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; \
         sandbox allow-scripts"
    )
}

/// The policy of every response of a local page with network access on: what any page may load, from
/// anywhere, sandboxed with scripts alone wherever it is loaded.
fn online_policy(token: &str) -> String {
    let own = own(token);
    format!(
        "default-src {own} http: https: ws: wss: data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; \
         object-src 'none'; form-action 'none'; sandbox allow-scripts"
    )
}

/// The policy of the wrapper document: no script of its own, and its one frame from the page's hosts.
fn wrapper_policy(hosts: &[String]) -> String {
    let sources: Vec<String> = hosts
        .iter()
        .flat_map(|h| [format!("http://{h}"), format!("https://{h}")])
        .collect();
    format!(
        "default-src 'none'; style-src 'unsafe-inline'; frame-src {}; sandbox allow-scripts",
        sources.join(" ")
    )
}

/// The features no background page may ask for (none of them would be granted to a frame with no origin;
/// said so anyway). WebRTC has no feature of its own here.
const PERMISSIONS_POLICY: &str =
    "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), \
     serial=(), hid=(), bluetooth=(), midi=(), payment=(), publickey-credentials-get=(), \
     screen-wake-lock=(), idle-detection=(), local-fonts=(), clipboard-read=(), clipboard-write=()";

/// `host[:port]` of a URL: what the guard and the wrapper's policy name it by.
fn host_of(url: &tauri::Url) -> Option<String> {
    let host = url.host_str()?;
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

fn escape_attribute(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Termpaper's document around an `http(s)` page loaded from its site: the page fills it, sandboxed as the
/// wrapper is (see the module's notes). Its `color-scheme: light dark` hands the page the scheme its own
/// frame is given (theme.ts `frameColorScheme`), so a page that follows `prefers-color-scheme` follows Theme.
fn wrapper(url: &tauri::Url) -> Vec<u8> {
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>html,body{{margin:0;width:100%;height:100%;\
         overflow:hidden;background:transparent;color-scheme:light dark}}iframe{{display:block;border:0;width:100%;height:100%}}</style>\
         </head><body><iframe src=\"{}\" sandbox=\"allow-scripts\" referrerpolicy=\"no-referrer\" \
         tabindex=\"-1\"></iframe></body></html>",
        escape_attribute(url.as_str())
    )
    .into_bytes()
}

/// WebRTC taken out of a page with network access off: its peer connections would send STUN and TURN
/// packets (and look up their servers' names) where no policy reaches. The runtime runs this first; the
/// engine guard (engine.rs, `RTC_OFF`) runs it in every frame too, the blank ones a page makes included.
pub const RTC_NAMES: &str = "['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel',\
    'RTCSessionDescription','RTCIceCandidate','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver',\
    'RTCDtlsTransport','RTCIceTransport','RTCSctpTransport','RTCCertificate','RTCDTMFSender',\
    'RTCRtpScriptTransform','RTCEncodedAudioFrame','RTCEncodedVideoFrame']";

/// The script, run in every frame of every window before its own (engine.rs), that takes WebRTC out of a
/// frame whose document, or the nearest document above it that it can read, is a background page with
/// network access off (its token begins with OFFLINE_MARK) or a program's page (`about:srcdoc`), and in the
/// first case takes connecting links and frames out too (`NO_HINTS`).
pub fn rtc_off_script() -> String {
    let offline = format!("{}/{OFFLINE_MARK}", base());
    format!(
        r#"(() => {{
  let w = window, url = '';
  try {{
    for (let i = 0; i < 16; i++) {{
      url = String(w.location.href);
      if (!url.startsWith('about:blank') || w === w.parent) break;
      w = w.parent;
    }}
  }} catch (e) {{}}
  const offline = url.startsWith({offline:?});
  if (!(offline || url.startsWith('about:srcdoc'))) return;
  for (const k of {RTC_NAMES}) {{
    try {{ Object.defineProperty(window, k, {{ value: undefined, configurable: false, writable: false }}); }} catch (e) {{}}
  }}
  try {{ Object.defineProperty(Navigator.prototype, 'mediaDevices', {{ value: undefined, configurable: false }}); }} catch (e) {{}}
  if (offline && !window.__termpaperNoHints) {{
    Object.defineProperty(window, '__termpaperNoHints', {{ value: true }});
{NO_HINTS}
  }}
}})();"#
    )
}

/// The link relations that open a connection, or look up a name, with no request a policy could refuse:
/// taken out of a page with network access off, in its markup (`no_hints`) and as its script makes links
/// (`NO_HINTS`).
const HINTS: [&str; 3] = ["preconnect", "dns-prefetch", "prerender"];

/// The elements that would make a window of their own (a browsing context): a page with network access off
/// has none, in its markup or made by its script (`NO_HINTS`, `no_hints`). Its policy refuses frames from
/// any address, but a blank or srcdoc frame is not an address: it would be a window of the page's own
/// origin, whose untouched prototypes the page could use to make a link that connects ahead.
const FRAME_TAGS: [&str; 7] = [
    "iframe",
    "frameset",
    "frame",
    "object",
    "embed",
    "portal",
    "fencedframe",
];

/// A page with network access off makes no link that connects ahead (preconnect, dns-prefetch, prerender).
/// What holds is the page's policy: each engine refuses such a link under it, in the page and in every
/// frame it makes, which inherits it (the background-page check's frames-off and vectors-off steps: the
/// trap hears no connection; with network access on, frames-on and vectors-on, it does). This is defense
/// in depth over that, and does not claim to close every way to make a frame or a link: the page's usual
/// ways to give a link those relations (the `rel` property and attribute, `Attr`'s value, `relList`, HTML
/// set as text, `DOMParser`, nodes put in the document) clean them, and its usual ways to make a frame
/// (`createElement`, HTML set as text, putting one in) make none. It runs first in the page (the runtime)
/// and again in every frame of an offline page that WebView2 runs its every-frame script in (engine.rs,
/// `rtc_off_script`).
const NO_HINTS: &str = r#"
  const FRAME = /^(iframe|frameset|frame|object|embed|portal|fencedframe)$/i;
  const ce = Document.prototype.createElement;
  Document.prototype.createElement = function (n, o) { return ce.call(this, FRAME.test(String(n)) ? 'no-' + String(n) : n, o); };
  const cen = Document.prototype.createElementNS;
  Document.prototype.createElementNS = function (ns, n, o) { const local = String(n).split(':').pop(); return cen.call(this, ns, FRAME.test(local) ? 'no-' + local : n, o); };
  const isFrame = (n) => n instanceof Element && FRAME.test(n.localName);
  const hint = (t) => /^(preconnect|dns-prefetch|prerender)$/i.test(t);
  const clean = (v) => String(v).split(/\s+/).filter((t) => !hint(t)).join(' ');
  const isRel = (el, name) => el instanceof HTMLLinkElement && String(name).toLowerCase() === 'rel';
  const setter = (proto, name, wrap) => {
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (d && d.set) Object.defineProperty(proto, name, { ...d, set: wrap(d.set) });
  };
  setter(HTMLLinkElement.prototype, 'rel', (set) => function (v) { return set.call(this, clean(v)); });
  const sa = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) { return sa.call(this, n, isRel(this, n) ? clean(v) : v); };
  const san = Element.prototype.setAttributeNS;
  Element.prototype.setAttributeNS = function (ns, n, v) { return san.call(this, ns, n, isRel(this, n) ? clean(v) : v); };
  for (const name of ['value', 'nodeValue', 'textContent']) {
    setter(Attr.prototype, name, (set) => function (v) { return set.call(this, this.ownerElement && isRel(this.ownerElement, this.name) ? clean(v) : v); });
  }
  const tl = DOMTokenList.prototype;
  for (const name of ['add', 'toggle']) { const f = tl[name]; tl[name] = function (t, ...rest) { return hint(t) ? false : f.call(this, t, ...rest); }; }
  const rep = tl.replace; tl.replace = function (a, b) { return hint(b) ? this.remove(a) : rep.call(this, a, b); };
  setter(tl, 'value', (set) => function (v) { return set.call(this, clean(v)); });
  const scrub = (html) => String(html)
    .replace(/<link\b[^>]*>/gi, (tag) => tag.replace(/\b(preconnect|dns-prefetch|prerender)\b/gi, 'no-$1'))
    .replace(/<(\/?)(iframe|frameset|frame|object|embed|portal|fencedframe)\b/gi, '<$1no-$2');
  for (const [proto, name] of [[Element.prototype, 'innerHTML'], [Element.prototype, 'outerHTML'], [ShadowRoot.prototype, 'innerHTML']]) {
    setter(proto, name, (set) => function (v) { return set.call(this, scrub(v)); });
  }
  const iah = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function (where, html) { return iah.call(this, where, scrub(html)); };
  for (const name of ['write', 'writeln']) { const f = Document.prototype[name]; Document.prototype[name] = function (...t) { return f.apply(this, t.map(scrub)); }; }
  const ccf = Range.prototype.createContextualFragment;
  Range.prototype.createContextualFragment = function (html) { return ccf.call(this, scrub(html)); };
  const pfs = DOMParser.prototype.parseFromString;
  DOMParser.prototype.parseFromString = function (text, type) { return pfs.call(this, scrub(text), type); };
  for (const proto of [Element.prototype, ShadowRoot.prototype, Document.prototype]) {
    const f = proto.setHTMLUnsafe; if (f) proto.setHTMLUnsafe = function (html) { return f.call(this, scrub(html)); };
  }
  // Whether `node` may go in: never a frame. Links in it lose their connecting relations, frames in it go.
  const cleanTree = (node) => {
    if (!(node instanceof Node)) return true;
    if (isFrame(node)) return false;
    const links = node instanceof HTMLLinkElement ? [node] : [];
    if (node.querySelectorAll) {
      links.push(...node.querySelectorAll('link[rel]'));
      for (const f of node.querySelectorAll('iframe,frameset,frame,object,embed,portal,fencedframe')) f.remove();
    }
    for (const l of links) { const v = l.getAttribute('rel'); if (v !== null && clean(v) !== v) sa.call(l, 'rel', clean(v)); }
    return true;
  };
  const wrapIn = (proto, name, nodesAt) => {
    const f = proto[name];
    if (typeof f === 'function') proto[name] = function (...a) {
      for (const n of nodesAt(a)) if (!cleanTree(n)) throw new DOMException('no frames in a page with network access off', 'NotSupportedError');
      return f.apply(this, a);
    };
  };
  const first = (a) => [a[0]];
  const all = (a) => a;
  for (const [proto, name, at] of [[Node.prototype, 'appendChild', first], [Node.prototype, 'insertBefore', first], [Node.prototype, 'replaceChild', first],
    [Element.prototype, 'append', all], [Element.prototype, 'prepend', all], [Element.prototype, 'before', all], [Element.prototype, 'after', all],
    [Element.prototype, 'replaceWith', all], [Element.prototype, 'replaceChildren', all], [Element.prototype, 'insertAdjacentElement', (a) => [a[1]]],
    [DocumentFragment.prototype, 'append', all], [DocumentFragment.prototype, 'prepend', all], [Document.prototype, 'append', all], [Document.prototype, 'prepend', all]]) {
    wrapIn(proto, name, at);
  }
"#;

/// `html` (a page with network access off) with the link relations of HINTS in its markup's `<link>` tags
/// made unknown ones (`no-preconnect`): the engine's look-ahead would connect for them before any script of
/// the page's, or Termpaper's, ran.
fn no_hints(html: &[u8]) -> Vec<u8> {
    let lower = html.to_ascii_lowercase();
    let mut out = Vec::with_capacity(html.len() + 64);
    let mut at = 0;
    while let Some(found) = find(&lower[at..], b"<link") {
        let start = at + found;
        let end = find(&lower[start..], b">").map_or(html.len(), |e| start + e + 1);
        out.extend_from_slice(&html[at..start]);
        let tag = &html[start..end];
        let tag_lower = &lower[start..end];
        let mut i = 0;
        while i < tag.len() {
            match HINTS
                .iter()
                .find(|h| tag_lower[i..].starts_with(h.as_bytes()))
            {
                Some(h) => {
                    out.extend_from_slice(b"no-");
                    out.extend_from_slice(&tag[i..i + h.len()]);
                    i += h.len();
                }
                None => {
                    out.push(tag[i]);
                    i += 1;
                }
            }
        }
        at = end;
    }
    out.extend_from_slice(&html[at..]);
    no_frames(&out)
}

/// `html` with every tag of FRAME_TAGS renamed (`<no-iframe>`): an unknown element, no window of its own.
/// Only tags of the markup are: not text in a comment, nor a raw-text element's (a script's, a style's, a
/// textarea's and the rest), nor an attribute's value. It reads the markup as the HTML parser does
/// (`skip_comment`, `tag_end`, `script_end`), so where they part a frame could be missed; the page's policy
/// still refuses what such a frame would reach for (see NO_HINTS).
fn no_frames(html: &[u8]) -> Vec<u8> {
    let lower = html.to_ascii_lowercase();
    let mut out = Vec::with_capacity(html.len() + 32);
    let mut i = 0;
    while i < html.len() {
        if html[i] != b'<' {
            out.push(html[i]);
            i += 1;
            continue;
        }
        if lower[i..].starts_with(b"<!--") {
            let end = skip_comment(&lower, i);
            out.extend_from_slice(&html[i..end]);
            i = end;
            continue;
        }
        // A markup declaration (the doctype, CDATA) or a processing instruction: to its first `>`.
        if matches!(lower.get(i + 1), Some(b'!' | b'?')) {
            let end = find(&lower[i..], b">").map_or(html.len(), |e| i + e + 1);
            out.extend_from_slice(&html[i..end]);
            i = end;
            continue;
        }
        let slash = usize::from(lower.get(i + 1) == Some(&b'/'));
        let name_at = i + 1 + slash;
        if !lower.get(name_at).is_some_and(u8::is_ascii_alphabetic) {
            out.push(html[i]);
            i += 1;
            continue;
        }
        let name_len = lower[name_at..]
            .iter()
            .take_while(|b| !b.is_ascii_whitespace() && **b != b'/' && **b != b'>')
            .count();
        let name = &lower[name_at..name_at + name_len];
        out.extend_from_slice(&html[i..name_at]);
        if FRAME_TAGS.iter().any(|t| t.as_bytes() == name) {
            out.extend_from_slice(b"no-");
        }
        let end = tag_end(&lower, name_at + name_len);
        out.extend_from_slice(&html[name_at..end]);
        i = end;
        if slash == 1 {
            continue;
        }
        // Raw text, to its end tag, as it is: a script's (with its escapes), a style's, a textarea's ...
        let raw_end = if name == b"script" {
            Some(script_end(&lower, i))
        } else if name == b"plaintext" {
            Some(html.len())
        } else if RAW_TEXT.contains(&name) {
            Some(end_tag(&lower, i, name).unwrap_or(html.len()))
        } else {
            None
        };
        if let Some(raw_end) = raw_end {
            out.extend_from_slice(&html[i..raw_end]);
            i = raw_end;
        }
    }
    out
}

/// The elements whose content the HTML parser takes as text to their end tag (`script` aside: `script_end`).
/// Not `iframe`'s: renamed, its content is markup, and a frame in it is renamed too.
const RAW_TEXT: [&[u8]; 7] = [
    b"style",
    b"textarea",
    b"title",
    b"xmp",
    b"noembed",
    b"noframes",
    b"noscript",
];

/// Where a comment beginning at `at` (`<!--`) ends, as the parser ends it: `<!-->` and `<!--->` are whole
/// comments; else at the first `-->` or `--!>`; unclosed, at the end.
fn skip_comment(lower: &[u8], at: usize) -> usize {
    let body = at + 4;
    if lower[body..].starts_with(b">") {
        return body + 1;
    }
    if lower[body..].starts_with(b"->") {
        return body + 2;
    }
    let close = find(&lower[body..], b"-->").map(|e| body + e + 3);
    let bang = find(&lower[body..], b"--!>").map(|e| body + e + 4);
    match (close, bang) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) | (None, Some(a)) => a,
        (None, None) => lower.len(),
    }
}

/// Where a tag whose attributes begin at `at` ends, past its `>`: a quote opens a value only right after
/// `=` (and white space), as the parser reads attributes; a quote anywhere else is part of a name or an
/// unquoted value.
fn tag_end(lower: &[u8], at: usize) -> usize {
    let mut k = at;
    let mut after_equals = false;
    while k < lower.len() {
        let b = lower[k];
        if b == b'>' {
            return k + 1;
        }
        if b == b'=' {
            after_equals = true;
            k += 1;
            continue;
        }
        if b.is_ascii_whitespace() {
            k += 1;
            continue;
        }
        if after_equals && (b == b'"' || b == b'\'') {
            k = find(&lower[k + 1..], &[b]).map_or(lower.len(), |e| k + 1 + e + 1);
        } else if after_equals {
            // An unquoted value: to white space or `>`.
            while k < lower.len() && !lower[k].is_ascii_whitespace() && lower[k] != b'>' {
                k += 1;
            }
        } else {
            k += 1;
            continue;
        }
        after_equals = false;
    }
    lower.len()
}

/// Where `</name` (followed by white space, `/` or `>`) begins at or after `at`.
fn end_tag(lower: &[u8], at: usize, name: &[u8]) -> Option<usize> {
    let mut from = at;
    loop {
        let found = from + find(&lower[from..], b"</")?;
        let after = found + 2 + name.len();
        if lower[found + 2..].starts_with(name)
            && lower
                .get(after)
                .is_none_or(|b| b.is_ascii_whitespace() || *b == b'/' || *b == b'>')
        {
            return Some(found);
        }
        from = found + 2;
    }
}

/// Where a script's text that begins at `at` ends (its `</script`), as the parser's script data states read
/// it: `<!--` escapes it, and in there `<script` double-escapes it, where a `</script` does not end it.
fn script_end(lower: &[u8], at: usize) -> usize {
    let tag_follows = |k: usize| {
        lower
            .get(k)
            .is_none_or(|b| b.is_ascii_whitespace() || *b == b'/' || *b == b'>')
    };
    #[derive(PartialEq)]
    enum State {
        Data,
        Escaped,
        DoubleEscaped,
    }
    let mut state = State::Data;
    let mut k = at;
    while k < lower.len() {
        let rest = &lower[k..];
        match state {
            State::Data => {
                if rest.starts_with(b"</script") && tag_follows(k + 8) {
                    return k;
                }
                if rest.starts_with(b"<!--") {
                    state = State::Escaped;
                    k += 4;
                    continue;
                }
            }
            State::Escaped => {
                if rest.starts_with(b"-->") {
                    state = State::Data;
                    k += 3;
                    continue;
                }
                if rest.starts_with(b"</script") && tag_follows(k + 8) {
                    return k;
                }
                if rest.starts_with(b"<script") && tag_follows(k + 7) {
                    state = State::DoubleEscaped;
                    k += 7;
                    continue;
                }
            }
            State::DoubleEscaped => {
                if rest.starts_with(b"-->") {
                    state = State::Data;
                    k += 3;
                    continue;
                }
                if rest.starts_with(b"</script") && tag_follows(k + 8) {
                    state = State::Escaped;
                    k += 8;
                    continue;
                }
            }
        }
        k += 1;
    }
    lower.len()
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// When a page opened, in milliseconds since the epoch: now, or in screen space (`screen`) the time the
/// first window opened that page (`source`) in this run of Termpaper, so every window's page keeps one
/// clock from one opening and their parts line up.
fn opened_at(source: &str, screen: bool, now: u64) -> u64 {
    static FIRST: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    if !screen {
        return now;
    }
    let mut first = crate::session::lock(FIRST.get_or_init(Default::default));
    *first.entry(source.to_string()).or_insert(now)
}

/// The opening a page at `source` shares in screen space (`opened_at`): the first window's to open it or
/// join screen space with it, for a window that joins without loading the page again.
#[tauri::command]
pub fn background_page_opened(source: String) -> u64 {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    opened_at(&source, true, now)
}

/// Linux: whether WebGL is drawn in software here, as the system says (WebKitGTK names every renderer
/// "Apple GPU" to a page, so a page cannot tell): Mesa told to (`LIBGL_ALWAYS_SOFTWARE`, or
/// `GALLIUM_DRIVER` llvmpipe, softpipe or swr), or no GPU to draw with (no DRM render node, and no
/// WSL's /dev/dxg). A virtual machine whose virtual GPU draws in software is not seen.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn software_gl_here(var: impl Fn(&str) -> Option<String>, exists: impl Fn(&str) -> bool) -> bool {
    let truthy = |v: Option<String>| v.is_some_and(|v| !v.is_empty() && v != "0" && v != "false");
    let forced = truthy(var("LIBGL_ALWAYS_SOFTWARE"))
        || var("GALLIUM_DRIVER").is_some_and(|d| {
            ["llvmpipe", "softpipe", "swr"].contains(&d.trim().to_ascii_lowercase().as_str())
        });
    let render_node = (128..136).any(|n| exists(&format!("/dev/dri/renderD{n}")));
    forced || !(render_node || exists("/dev/dxg"))
}

/// This run's answer to `software_gl_here` (Linux; elsewhere the page reads its renderer's name).
fn software_gl() -> bool {
    #[cfg(target_os = "linux")]
    {
        static SOFTWARE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *SOFTWARE.get_or_init(|| {
            let software = software_gl_here(
                |k| std::env::var(k).ok(),
                |p| std::path::Path::new(p).exists(),
            );
            if software {
                crate::applog::info(
                    "background page: WebGL is drawn in software here (no GPU, or Mesa told to)",
                );
            }
            software
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// A page's start for its runtime (`termpaperParams`): its quality (0 to 1; the pages' own default
/// 0.5), its settings' values that hold, its seed (413 when none is given), whether it may animate on
/// software WebGL (`software`, only when given true) and, when given, when it opened (`opened_at`), as JSON.
fn boot(given: Option<&serde_json::Value>) -> String {
    let quality = given
        .and_then(|b| b["quality"].as_f64())
        .filter(|q| q.is_finite())
        .map_or(0.5, |q| q.clamp(0.0, 1.0));
    let seed = given
        .and_then(|b| b["seed"].as_u64())
        .map_or(413, |s| s & 0xffff_ffff);
    let mut values = serde_json::Map::new();
    if let Some(given) = given.and_then(|b| b["values"].as_object()) {
        for (k, v) in given.iter().take(64) {
            let id = k.len() <= 40
                && k.starts_with(|c: char| c.is_ascii_alphabetic())
                && k.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            let value = v.is_boolean()
                || v.as_f64().is_some_and(f64::is_finite)
                || v.as_str().is_some_and(|t| t.len() <= 200);
            if id && value {
                values.insert(k.clone(), v.clone());
            }
        }
    }
    let mut out = serde_json::json!({ "quality": quality, "seed": seed, "values": values });
    if given.is_some_and(|b| b["software"] == serde_json::json!(true)) {
        out["software"] = serde_json::json!(true);
    }
    if software_gl() {
        out["softwareGl"] = serde_json::json!(true);
    }
    if let Some(at) = given
        .and_then(|b| b["opened"].as_f64())
        .filter(|t| t.is_finite() && *t > 0.0)
    {
        out["opened"] = serde_json::json!(at);
    }
    out.to_string()
}

/// The settings a page declares (its `<script type="application/termpaper-params">`, JSON), or null
/// when it has none: read from its HTML without running it.
fn manifest_in(html: &[u8]) -> Result<serde_json::Value, String> {
    let lower = html.to_ascii_lowercase();
    let Some(at) = [
        &b"type=\"application/termpaper-params\""[..],
        &b"type='application/termpaper-params'"[..],
    ]
    .iter()
    .find_map(|t| find(&lower, t)) else {
        return Ok(serde_json::Value::Null);
    };
    let open = at + find(&lower[at..], b">").ok_or("the settings' script is not closed")? + 1;
    let close =
        open + find(&lower[open..], b"</script").ok_or("the settings' script has no end")?;
    let text = std::str::from_utf8(&html[open..close]).map_err(|_| "the settings are not UTF-8")?;
    serde_json::from_str(text).map_err(|e| format!("the settings are not JSON: {e}"))
}

/// The settings the page at `source` declares (`manifest_in`), for Settings to show; null for a network
/// page or one with none. A local page is found as it would be served (`local`).
#[tauri::command]
pub async fn background_page_manifest(
    window: tauri::WebviewWindow,
    source: String,
) -> Result<serde_json::Value, String> {
    use tauri::Manager;
    let home = window.path().home_dir().ok();
    let broad = Broad::of(&window);
    let Location::Local { path, .. } = locate(&source, home.as_deref())? else {
        return Ok(serde_json::Value::Null);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let (root, document) = local(&path, &broad)?;
        let file = root.join(document);
        let size = std::fs::metadata(&file).map_err(|e| e.to_string())?.len();
        if size > MAX_WHOLE_BYTES {
            return Ok(serde_json::Value::Null);
        }
        manifest_in(&std::fs::read(&file).map_err(|e| e.to_string())?)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The runtime every HTML page Termpaper serves is given (see the module's notes); `offline` takes WebRTC
/// and connecting links out too.
fn runtime(offline: bool, boot: &str) -> String {
    let rtc = if offline {
        format!(
            "for (const k of {RTC_NAMES}) {{ try {{ Object.defineProperty(window, k, {{ value: undefined, configurable: false, writable: false }}); }} catch (e) {{}} }}\nif (!window.__termpaperNoHints) {{ Object.defineProperty(window, '__termpaperNoHints', {{ value: true }});\n{NO_HINTS}\n}}\n"
        )
    } else {
        String::new()
    };
    format!(
        r#"(() => {{
  {rtc}const off = (e) => e.preventDefault();
  for (const t of ['contextmenu', 'dragstart', 'selectstart', 'auxclick']) addEventListener(t, off, true);
  const plain = document.createElement('style');
  plain.textContent = '*{{user-select:none!important;-webkit-user-select:none!important;-webkit-user-drag:none!important}}';
  document.documentElement.appendChild(plain);
  const still = document.createElement('style');
  still.textContent = '*,*::before,*::after{{animation-play-state:paused!important;transition:none!important}}';
  const playing = new Set();
  let held = false;
  const hide = () => {{
    held = true;
    try {{
      document.documentElement.appendChild(still);
      for (const m of document.querySelectorAll('video,audio')) if (!m.paused) {{ playing.add(m); m.pause(); }}
    }} catch (e) {{}}
  }};
  const show = () => {{
    held = false;
    still.remove();
    for (const m of playing) m.play().catch(() => {{}});
    playing.clear();
  }};
  let told = false;
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? hide() : !told && show()));
  if (document.visibilityState === 'hidden') hide();
  const tell = (what) => {{ try {{ window.parent.postMessage(what, '*'); }} catch (e) {{}} }};
  // The page's quality, its settings' values and its seed, from Termpaper (Settings', saved per address),
  // and the local clock; each change told to `onChange` and as a termpaperparams event.
  let params = Object.freeze({boot});
  const changes = new Set();
  Object.defineProperty(window, 'termpaperParams', {{ value: Object.freeze({{
    get: () => params,
    onChange(f) {{ if (typeof f !== 'function') return () => {{}}; changes.add(f); return () => changes.delete(f); }},
  }}) }});
  Object.defineProperty(window, 'termpaperClock', {{ value: Object.freeze({{ now: () => Date.now() - new Date().getTimezoneOffset() * 60000 }}) }});
  // The frames the page draws and its canvases' kinds, for the window to ask (`stats`).
  let frames = 0, last = -1;
  const contexts = new Set();
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (f) => raf((t) => {{ if (t !== last) {{ last = t; frames++; }} f(t); }});
  for (const C of [window.HTMLCanvasElement, window.OffscreenCanvas]) {{
    const get = C && C.prototype.getContext;
    if (get) C.prototype.getContext = function (kind, ...rest) {{ const c = get.call(this, kind, ...rest); if (c) contexts.add(String(kind)); return c; }};
  }}
  // The system's sound, for a page that listens while Settings lets it: a spectrum and a level, never samples.
  const hearing = new Set();
  let heard = 0;
  Object.defineProperty(window, 'termpaperSound', {{ value: Object.freeze({{
    listen(f) {{
      if (typeof f !== 'function') return () => {{}};
      hearing.add(f);
      if (hearing.size === 1) tell({{ termpaperBackground: 'sound-wanted' }});
      return () => {{ if (hearing.delete(f) && !hearing.size) tell({{ termpaperBackground: 'sound-unwanted' }}); }};
    }},
  }}) }});
  // The window minimized or shown again, as Termpaper's page tells it (WebView2 keeps a minimized page visible).
  addEventListener('message', (e) => {{
    if (e.source !== window.parent || !e.data) return;
    const what = e.data.termpaperBackground;
    if (what === 'hide') {{ told = true; hide(); }}
    else if (what === 'show') {{ told = false; if (document.visibilityState !== 'hidden' && held) show(); }}
    else if (what === 'sound' && Array.isArray(e.data.bands)) {{
      heard++;
      const frame = Object.freeze({{ bands: Float32Array.from(e.data.bands), level: +e.data.level || 0, at: +e.data.at || Date.now() }});
      for (const f of hearing) try {{ f(frame); }} catch (x) {{}}
    }} else if (what === 'params' && e.data.params && typeof e.data.params === 'object') {{
      const p = e.data.params;
      params = Object.freeze({{ quality: Math.min(1, Math.max(0, +p.quality || 0)), seed: (+p.seed >>> 0), values: Object.freeze({{ ...(p.values || {{}}) }}) }});
      for (const f of changes) try {{ f(params); }} catch (x) {{}}
      try {{ dispatchEvent(new CustomEvent('termpaperparams', {{ detail: params }})); }} catch (x) {{}}
    }} else if (what === 'stats') {{
      let info = null;
      try {{ info = typeof window.termpaperInfo === 'function' ? JSON.parse(JSON.stringify(window.termpaperInfo())) : null; }} catch (x) {{}}
      tell({{ termpaperBackground: 'stats', id: e.data.id, frames, contexts: [...contexts], heard, held, info }});
    }}
  }});
  addEventListener('pagehide', () => {{
    try {{
      if (document.getAnimations) for (const a of document.getAnimations()) a.cancel();
      const gone = document.createElement('style');
      gone.textContent = '*,*::before,*::after{{animation:none!important;transition:none!important}}';
      document.documentElement.appendChild(gone);
    }} catch (e) {{}}
  }});
  // Ran: the window lets the page through its panes now (a document Termpaper did not serve, a "Not
  // found", never says so).
  const ready = () => {{ try {{ window.parent.postMessage({{ termpaperBackground: 'ready' }}, '*'); }} catch (e) {{}} }};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
}})();"#
    )
}

/// An HTML page as Termpaper serves it: its runtime first, and with network access off no connecting links
/// in its markup.
fn page_body(page: &Page, html: &[u8]) -> Vec<u8> {
    let html = if page.network {
        html.to_vec()
    } else {
        no_hints(html)
    };
    with_runtime(&html, &runtime_tag(&page.token))
}

/// What goes first in every HTML page Termpaper serves: no DNS prefetching, and the runtime. Short, so the
/// page's own `<meta charset>` stays within the first 1024 bytes, where the engine looks for it.
fn runtime_tag(token: &str) -> String {
    format!(
        "<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\"><script src=\"/{token}/{RUNTIME_PATH}\"></script>"
    )
}

/// `html` with `tag` right after its doctype (a BOM, white space, comments and an XML prolog before it
/// skipped: anything put before the doctype would throw the page into quirks mode), or at its start (after
/// a BOM) when it has none: before anything of the page's own. Its bytes are left as they are.
fn with_runtime(html: &[u8], tag: &str) -> Vec<u8> {
    let bom = if html.starts_with(&[0xEF, 0xBB, 0xBF]) {
        3
    } else {
        0
    };
    let mut i = bom;
    loop {
        i += html[i..]
            .iter()
            .take_while(|b| b.is_ascii_whitespace())
            .count();
        let rest = &html[i..];
        let end = if rest.starts_with(b"<!--") {
            find(&rest[4..], b"-->").map(|e| 4 + e + 3)
        } else if rest.len() >= 5 && rest[..5].eq_ignore_ascii_case(b"<?xml") {
            find(rest, b"?>").map(|e| e + 2)
        } else {
            None
        };
        match end {
            Some(e) => i += e,
            None => break,
        }
    }
    let rest = &html[i..];
    let at_doctype = rest.len() >= 9 && rest[..9].eq_ignore_ascii_case(b"<!doctype");
    let at = if at_doctype {
        rest.iter()
            .position(|&b| b == b'>')
            .map_or(bom, |end| i + end + 1)
    } else {
        bom
    };
    let mut out = Vec::with_capacity(html.len() + tag.len());
    out.extend_from_slice(&html[..at]);
    out.extend_from_slice(tag.as_bytes());
    out.extend_from_slice(&html[at..]);
    out
}

fn plain(status: StatusCode, text: &str, policy: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", policy)
        .body(text.as_bytes().to_vec())
        .expect("a plain response")
}

/// What a request to no page is answered with: nothing, and nothing it could run.
const NO_PAGE_POLICY: &str = "default-src 'none'; sandbox";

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

/// The headers every response of a page has: its type, its policy (on every response, whatever its type:
/// a document or worker of any type runs under it), no sniffing, no DNS prefetching, no caching.
fn headed(status: StatusCode, content_type: &str, policy: &str) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("X-DNS-Prefetch-Control", "off")
        .header("Permissions-Policy", PERMISSIONS_POLICY)
        .header("Content-Security-Policy", policy)
        // The page's frame has no origin of its own (sandboxed): its module scripts and fonts are CORS loads.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
}

/// A local page's file `rest` (its path after the token), with its range when asked for one.
fn serve_file(
    page: &Page,
    root: &Path,
    rest: &str,
    range_header: Option<&str>,
    policy: &str,
) -> Response<Vec<u8>> {
    let Some(path) = resolve(root, rest) else {
        return plain(StatusCode::NOT_FOUND, "Not found", policy);
    };
    let kind = content_type(&path.to_string_lossy());
    let Ok(mut file) = std::fs::File::open(&path) else {
        return plain(StatusCode::NOT_FOUND, "Not found", policy);
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if !is_html(kind) {
        if let Some((start, end)) = range_header.and_then(|r| range(r, len)) {
            let mut body = vec![0; (end - start + 1) as usize];
            if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut body).is_err() {
                return plain(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not read the file",
                    policy,
                );
            }
            return headed(StatusCode::PARTIAL_CONTENT, kind, policy)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .body(body)
                .expect("a range response");
        }
    }
    if len > MAX_WHOLE_BYTES {
        return plain(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Too large to serve whole: ask for a range",
            policy,
        );
    }
    let mut body = Vec::with_capacity(len as usize);
    if file.read_to_end(&mut body).is_err() {
        return plain(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not read the file",
            policy,
        );
    }
    if is_html(kind) {
        return headed(StatusCode::OK, kind, policy)
            .body(page_body(page, &body))
            .expect("a page response");
    }
    headed(StatusCode::OK, kind, policy)
        .header(header::ACCEPT_RANGES, "bytes")
        .body(body)
        .expect("a file response")
}

/// The scheme's answer to window `label`'s request for `path` (the URL's path).
fn respond(label: &str, path: &str, range_header: Option<&str>) -> Response<Vec<u8>> {
    let path = path.strip_prefix('/').unwrap_or(path);
    let (token, rest) = path.split_once('/').unwrap_or((path, ""));
    let page = {
        let windows = lock();
        // The window's page or one of its panes', by its token.
        let found = windows
            .pages
            .iter()
            .find(|(key, p)| of_window(key, label) && !token.is_empty() && p.token == token);
        match found {
            Some((_, p)) => p.clone(),
            None => return plain(StatusCode::NOT_FOUND, "Not found", NO_PAGE_POLICY),
        }
    };
    let policy = if page.network {
        online_policy(&page.token)
    } else {
        offline_policy(&page.token)
    };
    if rest == RUNTIME_PATH {
        return headed(StatusCode::OK, "text/javascript", &policy)
            .body(runtime(!page.network, &page.boot).into_bytes())
            .expect("the runtime");
    }
    match &page.source {
        Source::Folder { root, .. } => serve_file(&page, root, rest, range_header, &policy),
        Source::Fetched {
            body,
            content_type,
            document,
        } => {
            if decode(rest).as_deref() != Some(document.as_str()) {
                return plain(StatusCode::NOT_FOUND, "Not found", &policy);
            }
            headed(StatusCode::OK, content_type, &policy)
                .body(page_body(&page, body))
                .expect("a page response")
        }
        Source::Wrapper { url, hosts } => {
            if !rest.is_empty() {
                return plain(StatusCode::NOT_FOUND, "Not found", &policy);
            }
            headed(
                StatusCode::OK,
                "text/html; charset=utf-8",
                &wrapper_policy(hosts),
            )
            .body(wrapper(url))
            .expect("a wrapper response")
        }
    }
}

/// The turns at answering: at most AT_ONCE requests are read and answered at once. A request waits for its
/// turn on the async runtime, holding no thread; only its read and answer take one of the blocking pool's
/// (which the app's own file and shell work shares).
fn turns() -> &'static tokio::sync::Semaphore {
    static TURNS: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    TURNS.get_or_init(|| tokio::sync::Semaphore::new(AT_ONCE))
}

/// The scheme's handler (lib.rs registers it): each request answered off the main thread, in turn.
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
    tauri::async_runtime::spawn(async move {
        let Ok(_turn) = turns().acquire().await else {
            return;
        };
        let response = tauri::async_runtime::spawn_blocking(move || {
            respond(&label, &path, range_header.as_deref())
        })
        .await;
        // A panic while answering is answered too: the engine would wait for the request for ever.
        responder.respond(response.unwrap_or_else(|_| {
            plain(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not answer",
                NO_PAGE_POLICY,
            )
        }));
    });
}

/// Whether a frame of window `label` may go to `url` as its background page or one of its panes': one of
/// that page's own URLs under its token, or with network access on, a page of one of the `http(s)` page's
/// hosts.
pub fn frame_allowed(label: &str, url: &str) -> bool {
    let windows = lock();
    windows
        .pages
        .iter()
        .any(|(key, page)| of_window(key, label) && page_allows(page, url))
}

/// Whether `page`'s frame may go to `url` (`frame_allowed`).
fn page_allows(page: &Page, url: &str) -> bool {
    if url.starts_with(&own(&page.token)) {
        return true;
    }
    match (&page.source, page.network) {
        (Source::Wrapper { hosts, .. }, true) => tauri::Url::parse(url).is_ok_and(|u| {
            // One of its hosts, by http or https (a redirect to https), at the port the address names.
            matches!(u.scheme(), "http" | "https")
                && host_of(&u).is_some_and(|h| hosts.contains(&h))
        }),
        _ => false,
    }
}

/// The window's page, and its panes', are gone with it.
pub fn forget(label: &str) {
    let mut windows = lock();
    windows.pages.retain(|key, _| !of_window(key, label));
    windows.generation.retain(|key, _| !of_window(key, label));
}

/// What the frame is given: its URL, and whether Termpaper serves its page itself (`served`: its runtime
/// says when it has run) or it is a network page in the wrapper (whose load is all the window hears).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    url: String,
    served: bool,
}

fn token(network: bool) -> String {
    let mark = if network { 'n' } else { OFFLINE_MARK };
    format!("{mark}{}", uuid::Uuid::new_v4().simple())
}

/// Folders a page must not be served from (`local`): it would read everything in them.
#[derive(Debug, Default)]
pub struct Broad(Vec<PathBuf>);

impl Broad {
    /// The home folder, Desktop, Documents and Downloads, as the window's system has them.
    fn of(window: &tauri::WebviewWindow) -> Self {
        use tauri::Manager;
        let p = window.path();
        Broad(
            [
                p.home_dir(),
                p.desktop_dir(),
                p.document_dir(),
                p.download_dir(),
            ]
            .into_iter()
            .flatten()
            .filter_map(|d| std::fs::canonicalize(d).ok())
            .collect(),
        )
    }

    fn covers(&self, root: &Path) -> bool {
        root.parent().is_none() || self.0.iter().any(|d| d == root)
    }
}

/// A local page: its folder and document, or why not.
fn local(path: &Path, broad: &Broad) -> Result<(PathBuf, String), String> {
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
    if hidden(&document) {
        return Err(format!("a hidden file is never served: {}", real.display()));
    }
    if !is_html(content_type(&document)) {
        return Err(format!(
            "not an HTML page (.html or .htm): {}",
            real.display()
        ));
    }
    if broad.covers(&root) {
        return Err(format!(
            "the page could read everything in {}: put it in a folder of its own",
            root.display()
        ));
    }
    Ok((root, document))
}

/// Whether `url` is on this machine or the local network (an address, or `localhost`).
fn private_host(url: &tauri::Url) -> bool {
    let Some(host) = url.host_str() else {
        return true;
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    match host.parse::<std::net::IpAddr>() {
        Ok(ip) => private_ip(ip),
        Err(_) => {
            let lower = host.to_ascii_lowercase();
            lower == "localhost" || lower.ends_with(".localhost")
        }
    }
}

/// Whether `ip` is on this machine or a local network: loopback, private, link-local, unspecified, `0.0.0.0/8`,
/// carrier-grade NAT (`100.64.0.0/10`), unique-local IPv6, and an IPv4 address mapped into IPv6.
fn private_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_unspecified()
                || a == 0
                || (a == 100 && (64..128).contains(&b))
        }
        std::net::IpAddr::V6(ip) => {
            if let Some(v4) = ip.to_ipv4_mapped() {
                return private_ip(std::net::IpAddr::V4(v4));
            }
            ip.is_loopback()
                || ip.is_unspecified()
                || (ip.segments()[0] & 0xfe00) == 0xfc00
                || (ip.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Whether the page's own address is on this machine or a local network (its host such an address, or a name
/// with such an address): then its redirects may stay there; else no connection goes to one.
async fn local_address(url: &tauri::Url) -> bool {
    if private_host(url) {
        return true;
    }
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        return true;
    };
    match tokio::net::lookup_host((host, port)).await {
        Ok(mut addrs) => addrs.any(|a| private_ip(a.ip())),
        Err(_) => false,
    }
}

/// The client's name lookup: with `local` false, a name's addresses on this machine or a local network are
/// dropped (none left: the name is not found). The lookup the connection is made with is this one, so a name
/// that answers otherwise the next time (a rebinding one) gains nothing.
struct Lookup {
    local: bool,
}

impl reqwest::dns::Resolve for Lookup {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let local = self.local;
        let host = name.as_str().to_string();
        Box::pin(async move {
            let found: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .filter(|a| local || !private_ip(a.ip()))
                .collect();
            if found.is_empty() {
                return Err(format!("{host}: no address on the network").into());
            }
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// A client for a page's address: redirects followed (10 at most). With `local` false (the address is on the
/// network) no connection goes to this machine or a local network: not by a redirect to such an address, nor
/// by a name that resolves to one (`Lookup`).
fn client(local: bool) -> Result<reqwest::Client, String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .user_agent("Termpaper")
        .timeout(FETCH_TIMEOUT)
        .dns_resolver(std::sync::Arc::new(Lookup { local }))
        // Straight to the page's address, never through a proxy: a proxy would make the connection, to an
        // address `Lookup` never saw.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 10 {
                attempt.error("too many redirects")
            } else if !local && private_host(attempt.url()) {
                attempt.error("a redirect from the network to this machine or the local network")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| e.to_string())
}

/// An `http(s)` page's document, fetched once, up to MAX_FETCHED_BYTES: its body and type.
async fn fetch(url: &tauri::Url) -> Result<(Vec<u8>, String), String> {
    let mut response = client(local_address(url).await)?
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
        .ok_or_else(|| format!("{url}: no content type"))?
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

/// The hosts a network page may load from: its own, and the one its address ends at after its redirects
/// (asked once, as it opens; unreachable now, its own alone).
async fn hosts(url: &tauri::Url) -> Vec<String> {
    let mut hosts: Vec<String> = host_of(url).into_iter().collect();
    let last = match client(local_address(url).await) {
        Ok(c) => c
            .get(url.as_str())
            .send()
            .await
            .ok()
            .map(|r| r.url().clone()),
        Err(_) => None,
    };
    if let Some(h) = last.as_ref().and_then(host_of) {
        if !hosts.contains(&h) {
            hosts.push(h);
        }
    }
    hosts
}

/// What `source` (the setting's text) is, made ready to serve: the page, and its frame's URL.
async fn prepare(
    source: &str,
    network: bool,
    home: Option<&Path>,
    broad: &Broad,
) -> Result<(Page, Opened), String> {
    let token = token(network);
    let own = own(&token);
    let (source, url, served) = match locate(source, home)? {
        Location::Local { path, query } => {
            let (root, document) = local(&path, broad)?;
            let query = query.map(|q| format!("?{q}")).unwrap_or_default();
            let url = format!("{own}{}{query}", encode_segment(&document));
            (Source::Folder { root, document }, url, true)
        }
        Location::Remote(remote) if network => {
            let hosts = hosts(&remote).await;
            (Source::Wrapper { url: remote, hosts }, own.clone(), false)
        }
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
                true,
            )
        }
    };
    Ok((
        Page {
            token,
            network,
            source,
            boot: boot(None),
        },
        Opened { url, served },
    ))
}

/// Makes `source` window `label`'s background page, in place of any before; what its frame is given. An
/// open overtaken meanwhile (another open, or a close, began after it) changes nothing and says so.
async fn open(
    label: &str,
    source: &str,
    network: bool,
    home: Option<&Path>,
    broad: &Broad,
) -> Result<Opened, String> {
    let generation = lock().next(label);
    let prepared = prepare(source, network, home, broad).await;
    let mut windows = lock();
    if !windows.current(label, generation) {
        return Err("overtaken by a later choice".into());
    }
    match prepared {
        Ok((page, opened)) => {
            windows.pages.insert(label.to_string(), page);
            Ok(opened)
        }
        Err(e) => {
            windows.pages.remove(label);
            Err(e)
        }
    }
}

/// No page for window `label`, and any open still under way comes to nothing.
fn close(label: &str) {
    let mut windows = lock();
    windows.next(label);
    windows.pages.remove(label);
}

/// The error a page left out for safety says (src/background-page.ts shows Load again for it).
pub const SAFE_MODE: &str = "safe mode";

/// This run of Termpaper, as the trial file names it.
fn run() -> &'static str {
    static RUN: OnceLock<String> = OnceLock::new();
    RUN.get_or_init(|| uuid::Uuid::new_v4().simple().to_string())
}

/// macOS and Linux: the file that says a background page is open in this run (`trial`). On these platforms
/// the page runs on the window's own thread (WebKit has no out-of-process frames), so a page that hangs
/// hangs its window, and Termpaper can only be ended. A run that ends so leaves the file, and the next run
/// does not open the same page again until the user asks (Load again: `retry`). A clean exit and a close
/// of the page (Background type: Image) remove it; a page reloaded within the run (a crash, a recycle) is
/// opened again as ever.
fn trial_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    crate::config::data_dir(app)
        .ok()
        .map(|d| d.join("background-trial.json"))
}

/// Whether `source` was open when an earlier run of Termpaper ended without exiting (`trial_file`).
fn left_open_before(app: &tauri::AppHandle, source: &str) -> bool {
    let Some(text) = trial_file(app).and_then(|f| std::fs::read_to_string(f).ok()) else {
        return false;
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    v["run"].as_str() != Some(run()) && v["source"].as_str() == Some(source.trim())
}

fn trial(app: &tauri::AppHandle, source: &str) {
    if let Some(f) = trial_file(app) {
        let text = serde_json::json!({ "run": run(), "source": source.trim() }).to_string();
        if let Err(e) = std::fs::write(&f, text) {
            crate::applog::warn(&format!(
                "background page: the trial file was not written ({e}): a page that hangs is opened again at the next start"
            ));
        }
    }
}

/// No background page is on trial any more: Termpaper exits cleanly, or the page was closed.
pub fn end_trial(app: &tauri::AppHandle) {
    if let Some(f) = trial_file(app).filter(|f| f.is_file()) {
        if let Err(e) = std::fs::remove_file(&f) {
            crate::applog::warn(&format!(
                "background page: the trial file was not removed ({e}): its page waits for Load again at the next start"
            ));
        }
    }
}

/// The window's background page, from Settings (`backgroundPageUrl`, `backgroundPageNetwork`), or with
/// `pane` that pane's own (Pane Settings' Background): what its frame is given (src/background-page.ts).
/// On macOS and Linux a page that was open when an earlier run ended without exiting is not opened again
/// (`trial_file`): the error says SAFE_MODE, until `retry`.
#[tauri::command]
pub async fn background_page_open(
    window: tauri::WebviewWindow,
    source: String,
    network: bool,
    retry: Option<bool>,
    pane: Option<String>,
    boot: Option<serde_json::Value>,
) -> Result<Opened, String> {
    use tauri::Manager;
    let label = slot(window.label(), pane.as_deref()).ok_or("not a pane's id")?;
    // As the log says it: the window, and the pane's page (never its id: the log is the user's to send).
    let said = format!(
        "window {}{}",
        window.label(),
        if pane.is_some() { ", a pane's" } else { "" }
    );
    let app = window.app_handle().clone();
    if !cfg!(windows) && retry != Some(true) && left_open_before(&app, &source) {
        crate::applog::warn(&format!(
            "{said}: the background page was open when Termpaper last ended without exiting: not opened again"
        ));
        return Err(format!(
            "{SAFE_MODE}: this page was open when Termpaper last stopped without quitting, so it was not opened again"
        ));
    }
    let home = window.path().home_dir().ok();
    let broad = Broad::of(&window);
    let opened = open(&label, &source, network, home.as_deref(), &broad).await;
    if opened.is_ok() {
        // (when it opened: now, or in screen space when the first window opened it)
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let screen = boot.as_ref().is_some_and(|b| b["screen"] == true);
        let mut given = boot.clone().unwrap_or_else(|| serde_json::json!({}));
        if given.is_object() {
            given["opened"] = serde_json::json!(opened_at(&source, screen, now));
        }
        if let Some(page) = lock().pages.get_mut(&label) {
            page.boot = self::boot(Some(&given));
        }
    }
    match &opened {
        Ok(_) if !cfg!(windows) => trial(&app, &source),
        Ok(_) => {}
        Err(e) => crate::applog::warn(&format!("{said}: the background page did not open: {e}")),
    }
    opened
}

/// The folder of the background pages installed with Termpaper (its resources' `backgrounds`), when it is
/// there; else the one beside the program, where a development build in a target folder not named
/// `target` has them (Tauri looks for its resources elsewhere then).
fn installed_folder(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.join("backgrounds")));
    let resources = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("backgrounds"));
    let dir = resources.into_iter().chain(beside).find(|d| d.is_dir())?;
    Some(plain_folder(&dir))
}

/// `dir` as the system's file dialog takes it: Windows' \?\ form (which a file: URL cannot hold, and
/// the shell cannot parse) dropped, and its separators the system's own.
fn plain_folder(dir: &Path) -> PathBuf {
    let text = dir.to_string_lossy().into_owned();
    let text = match text.strip_prefix(r"\\?\") {
        Some(plain) if !plain.starts_with("UNC") => plain.to_owned(),
        _ => text,
    };
    if cfg!(windows) {
        PathBuf::from(text.replace('/', "\\"))
    } else {
        PathBuf::from(text)
    }
}

/// Whether the system's file dialog can open in `dir`: on Windows, whether the shell parses it into an
/// item (the dialog's folder, rfd's SetFolder; a path it cannot parse leaves the dialog where it last was).
fn dialog_can_open(dir: &Path) -> bool {
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
        use windows::Win32::UI::Shell::{IShellItem, SHCreateItemFromParsingName};
        let path = HSTRING::from(dir.as_os_str());
        // SAFETY: COM is initialized and uninitialized on this thread alone, and the shell item made
        // under it is dropped before CoUninitialize; `path` is a valid, owned wide string.
        std::thread::spawn(move || unsafe {
            let init = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            // The item is dropped here, before COM is let go.
            let parsed = SHCreateItemFromParsingName::<_, _, IShellItem>(&path, None).is_ok();
            if init {
                CoUninitialize();
            }
            parsed
        })
        .join()
        .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        dir.is_absolute() && dir.is_dir()
    }
}

/// `path` as a `file:` URL, the way the address field takes it.
pub(crate) fn file_url(path: &Path) -> Result<String, String> {
    tauri::Url::from_file_path(path)
        .map(|u| u.to_string())
        .map_err(|_| format!("not a full path: {}", path.display()))
}

/// Settings' Browse...: a page picked in the system's dialog (`file_dialog`), which opens in the folder
/// of the pages installed with Termpaper, as a `file:` URL; None for a cancel. The dev harness's answer
/// is taken instead of the dialog (a name, and the page's query if any: a page in that folder).
#[tauri::command]
pub async fn pick_background_page(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    use tauri::Manager;
    let folder = installed_folder(window.app_handle());
    crate::applog::info(&format!(
        "background page: the file dialog opens in {}",
        folder
            .as_deref()
            .map_or("the system's choice of folder".into(), |f| format!(
                "{} ({})",
                f.display(),
                if dialog_can_open(f) {
                    "a folder the dialog can open"
                } else {
                    "a folder the dialog cannot open"
                }
            ))
    ));
    let picked = match crate::dev_harness::take_dialog_answer() {
        Some(file) if file.is_relative() => {
            // A page in the folder, by name, and the page's query after it (`sky.html?lat=1`).
            let text = file.to_string_lossy().into_owned();
            let (name, query) = text.split_once('?').unwrap_or((&text, ""));
            let Some(folder) = folder else {
                return Ok(None);
            };
            let url = file_url(&folder.join(name))?;
            return Ok(Some(if query.is_empty() {
                url
            } else {
                format!("{url}?{query}")
            }));
        }
        Some(file) => Some(file),
        None => crate::file_dialog::pick_file(window, folder, &crate::file_dialog::PAGES).await,
    };
    picked.map(|p| file_url(&p)).transpose()
}

/// The window has no background page now (Background type: Image, or no URL), or with `pane`, that pane
/// has none of its own.
#[tauri::command]
pub fn background_page_close(window: tauri::WebviewWindow, pane: Option<String>) {
    use tauri::Manager;
    if let Some(key) = slot(window.label(), pane.as_deref()) {
        close(&key);
    }
    // Another window may still show the page: the trial goes on while any does.
    if lock().pages.is_empty() {
        end_trial(window.app_handle());
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn software_gl_is_mesa_told_to_or_no_gpu_device() {
        use super::software_gl_here;
        let none = |_: &str| None;
        let gpu = |p: &str| p == "/dev/dri/renderD128";
        let wsl = |p: &str| p == "/dev/dxg";
        let nothing = |_: &str| false;
        assert!(!software_gl_here(none, gpu));
        assert!(!software_gl_here(none, wsl));
        assert!(software_gl_here(none, nothing));
        let forced = |k: &str| (k == "LIBGL_ALWAYS_SOFTWARE").then(|| "1".to_string());
        assert!(software_gl_here(forced, gpu));
        let off = |k: &str| (k == "LIBGL_ALWAYS_SOFTWARE").then(|| "0".to_string());
        assert!(!software_gl_here(off, gpu));
        let pipe = |k: &str| (k == "GALLIUM_DRIVER").then(|| "llvmpipe".to_string());
        assert!(software_gl_here(pipe, wsl));
        let d3d = |k: &str| (k == "GALLIUM_DRIVER").then(|| "d3d12".to_string());
        assert!(!software_gl_here(d3d, wsl));
    }

    use super::*;

    #[test]
    fn the_dialogs_folder_is_plain_and_one_it_can_open() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("backgrounds");
        let dir = dir.canonicalize().unwrap();
        let plain = plain_folder(&dir);
        assert!(
            !plain.to_string_lossy().starts_with(r"\\?\"),
            "{}",
            plain.display()
        );
        if cfg!(windows) {
            assert!(
                !plain.to_string_lossy().contains('/'),
                "{}",
                plain.display()
            );
            assert_eq!(plain_folder(Path::new("C:/a/b")), PathBuf::from(r"C:\a\b"));
        }
        assert!(dialog_can_open(&plain), "{}", plain.display());
        assert!(!dialog_can_open(Path::new("no such/folder here")));
    }

    #[test]
    fn a_page_starts_with_its_quality_values_and_seed_and_nothing_else() {
        let b: serde_json::Value = serde_json::from_str(&boot(None)).unwrap();
        assert_eq!(
            b,
            serde_json::json!({ "quality": 0.5, "seed": 413, "values": {} })
        );
        let given = serde_json::json!({
            "quality": 7, "seed": 5_000_000_000u64,
            "values": { "lat": 51.5, "deg": 180, "on": true, "hue": "#ff0000", "9bad": 1, "obj": { "x": 1 }, "long": "x".repeat(300) },
        });
        let b: serde_json::Value = serde_json::from_str(&boot(Some(&given))).unwrap();
        assert_eq!(b["quality"], 1.0);
        assert_eq!(b.get("software"), None);
        assert_eq!(b["seed"], 5_000_000_000u64 & 0xffff_ffff);
        assert_eq!(
            b["values"],
            serde_json::json!({ "lat": 51.5, "deg": 180, "on": true, "hue": "#ff0000" })
        );
        let r = runtime(true, &boot(Some(&given)));
        assert!(
            r.contains("termpaperParams") && r.contains("\"lat\":51.5"),
            "{r}"
        );
        // Animate without a GPU: only a true given goes through.
        let soft = serde_json::json!({ "software": true });
        let b: serde_json::Value = serde_json::from_str(&boot(Some(&soft))).unwrap();
        assert_eq!(b["software"], true);
        let not = serde_json::json!({ "software": "yes" });
        let b: serde_json::Value = serde_json::from_str(&boot(Some(&not))).unwrap();
        assert_eq!(b.get("software"), None);
    }

    #[test]
    fn a_page_opens_now_or_in_screen_space_when_its_first_window_opened_it() {
        assert_eq!(opened_at("C:/bg/a.html", false, 1000), 1000);
        assert_eq!(opened_at("C:/bg/a.html", true, 2000), 2000);
        assert_eq!(opened_at("C:/bg/a.html", true, 5000), 2000);
        assert_eq!(opened_at("C:/bg/b.html", true, 7000), 7000);
        assert_eq!(opened_at("C:/bg/a.html", false, 9000), 9000);
        let b: serde_json::Value =
            serde_json::from_str(&boot(Some(&serde_json::json!({ "opened": 1234.0 })))).unwrap();
        assert_eq!(b["opened"], 1234.0);
        let b: serde_json::Value =
            serde_json::from_str(&boot(Some(&serde_json::json!({ "opened": "x" })))).unwrap();
        assert!(b.get("opened").is_none());
    }

    #[test]
    fn a_page_s_settings_are_read_from_its_html_without_running_it() {
        let html = br#"<!doctype html><title>x</title><script type="application/termpaper-params">[{"id":"lat","label":"Latitude","type":"range","min":-90,"max":90}]</script><script>run()</script>"#;
        assert_eq!(manifest_in(html).unwrap()[0]["id"], "lat");
        assert_eq!(
            manifest_in(b"<!doctype html><p>none").unwrap(),
            serde_json::Value::Null
        );
        assert!(
            manifest_in(br#"<script type='application/termpaper-params'>[oops</script>"#).is_err()
        );
    }

    #[test]
    fn a_picked_page_becomes_a_file_url_the_field_takes_back() {
        let page = std::env::temp_dir().join("sky through the screen.html");
        let url = file_url(&page).unwrap();
        assert!(url.starts_with("file:///"), "{url}");
        assert!(url.ends_with("/sky%20through%20the%20screen.html"), "{url}");
        assert_eq!(
            locate(&url, None).unwrap(),
            Location::Local {
                path: page,
                query: None
            }
        );
        assert!(file_url(Path::new("relative.html")).is_err());
    }

    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("termpaper-bg-{}", token(false)));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::create_dir_all(dir.join(".secret")).unwrap();
        std::fs::write(
            dir.join("index.html"),
            "<!DOCTYPE html><html><head><title>t</title></head><body>hi</body></html>",
        )
        .unwrap();
        std::fs::write(dir.join("sub").join("a b.css"), "body{}").unwrap();
        std::fs::write(dir.join("x.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>fetch('http://example.com/')</script></svg>").unwrap();
        std::fs::write(dir.join("w.js"), "fetch('http://example.com/')").unwrap();
        std::fs::write(dir.join(".secret").join("key"), "k").unwrap();
        std::fs::write(dir.join(".env"), "k").unwrap();
        std::fs::write(dir.join("video.webm"), (0..100u8).collect::<Vec<_>>()).unwrap();
        std::fs::canonicalize(dir).unwrap()
    }

    fn outside(root: &Path) -> PathBuf {
        let secret = root
            .parent()
            .unwrap()
            .join(format!("secret-{}.txt", token(false)));
        std::fs::write(&secret, "secret").unwrap();
        secret
    }

    fn opened(label: &str, source: &str, network: bool) -> Result<Opened, String> {
        tauri::async_runtime::block_on(open(label, source, network, None, &Broad::default()))
    }

    fn path_of(o: &Opened) -> String {
        o.url.strip_prefix(base()).unwrap().to_string()
    }

    #[test]
    fn a_page_is_a_url_a_file_url_a_home_path_or_a_full_path() {
        assert!(
            matches!(locate("https://example.com/a?b=1", None), Ok(Location::Remote(u)) if u.query() == Some("b=1"))
        );
        assert!(matches!(
            locate("  HTTP://example.com ", None),
            Ok(Location::Remote(_))
        ));
        let full = if cfg!(windows) {
            r"C:\pages\bg.html"
        } else {
            "/pages/bg.html"
        };
        assert_eq!(
            locate(&format!("\"{full}\""), None),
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
            locate(file, None),
            Ok(Location::Local {
                path: PathBuf::from(full),
                query: Some("port=1".into())
            })
        );
        let home = std::env::temp_dir();
        assert_eq!(
            locate("~/bg/index.html", Some(&home)),
            Ok(Location::Local {
                path: home.join("bg/index.html"),
                query: None
            })
        );
        assert!(locate("~/bg/index.html", None).is_err());
        assert!(locate("", None).is_err());
        assert!(locate("pages/bg.html", None).is_err());
        assert!(locate("ftp://example.com/", None).is_err());
        assert!(locate("javascript:alert(1)", None).is_err());
        assert!(locate("http://", None).is_err());
    }

    #[test]
    fn only_files_in_the_pages_folder_are_served_and_never_hidden_ones() {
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
            ".secret/key".into(),
            "%2esecret/key".into(),
            ".env".into(),
            "sub".into(),
            "".into(),
            "%zz".into(),
        ] {
            assert_eq!(resolve(&root, &escape), None, "{escape}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_folder_or_to_a_hidden_one_is_not_followed() {
        let root = folder();
        let secret = outside(&root);
        std::os::unix::fs::symlink(&secret, root.join("link.txt")).unwrap();
        assert_eq!(resolve(&root, "link.txt"), None);
        std::os::unix::fs::symlink(root.join(".secret"), root.join("plain")).unwrap();
        assert_eq!(resolve(&root, "plain/key"), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_out_of_the_folder_or_to_a_hidden_one_is_not_followed() {
        let root = folder();
        let out = root.parent().unwrap().join(format!("out-{}", token(false)));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("f.txt"), "x").unwrap();
        let junction = |link: &Path, target: &Path| {
            let made = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .unwrap();
            assert!(made.status.success(), "{made:?}");
        };
        junction(&root.join("j"), &out);
        assert_eq!(resolve(&root, "j/f.txt"), None);
        junction(&root.join("plain"), &root.join(".secret"));
        assert_eq!(resolve(&root, "plain/key"), None);
        // A short (8.3) name of a file inside is the file, inside: served as its long name is.
        let long = root.join("a-rather-long-file-name.txt");
        std::fs::write(&long, "x").unwrap();
        let short = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "(New-Object -ComObject Scripting.FileSystemObject).GetFile($args[0]).ShortName",
            ])
            .arg(&long)
            .output()
            .unwrap();
        let short = String::from_utf8_lossy(&short.stdout).trim().to_string();
        if !short.is_empty() && short != "a-rather-long-file-name.txt" {
            assert_eq!(resolve(&root, &short), Some(long.clone()), "{short}");
        }
    }

    #[test]
    fn a_page_in_a_folder_too_broad_is_refused() {
        let root = folder();
        let broad = Broad(vec![root.clone()]);
        assert!(local(&root.join("index.html"), &broad)
            .unwrap_err()
            .contains("a folder of its own"));
        assert!(local(&root.join("index.html"), &Broad::default()).is_ok());
        assert!(local(&root.join(".env"), &Broad::default()).is_err());
        // Only an HTML page: an .xhtml, .svg or .xml one would run with no runtime (never shown, its links
        // and frames not taken out).
        for other in ["x.svg", "w.js", "page.xhtml"] {
            std::fs::write(root.join(other), "x").unwrap();
            assert!(local(&root.join(other), &Broad::default())
                .unwrap_err()
                .contains("not an HTML page"));
        }
        // A drive's root, or /.
        assert!(Broad::default().covers(Path::new(if cfg!(windows) { "C:\\" } else { "/" })));
    }

    #[test]
    fn network_off_lets_nothing_reach_the_network_and_allows_no_frames() {
        let p = offline_policy("x0");
        assert!(p.contains("connect-src 'none'"));
        assert!(p.contains("frame-src 'none'") && p.contains("child-src 'none'"));
        assert!(p.ends_with("sandbox allow-scripts"));
        assert!(p.starts_with("default-src 'none';"));
        // Every source is the page's own folder, data: or blob: (or inline): no scheme or host of the network.
        for directive in p.split(';').filter(|d| !d.trim().starts_with("sandbox")) {
            for source in directive.split_whitespace().skip(1) {
                assert!(
                    source == own("x0")
                        || ["data:", "blob:"].contains(&source)
                        || source.starts_with('\''),
                    "{source} in {directive}"
                );
            }
        }
        let on = online_policy("n0");
        assert!(on.contains("https:") && on.contains("wss:") && !on.contains("connect-src"));
        assert!(on.ends_with("sandbox allow-scripts"));
        assert!(wrapper_policy(&["a.example".into()]).ends_with("sandbox allow-scripts"));
    }

    #[test]
    fn the_runtime_comes_first_after_the_doctype_and_the_bytes_stay_as_they_were() {
        let tag = runtime_tag("x1");
        let page = with_runtime(
            b"<!DOCTYPE html><HTML lang=en><Head><script>own()</script></head></html>",
            &tag,
        );
        assert!(page.starts_with(format!("<!DOCTYPE html>{tag}<HTML").as_bytes()));
        let bom = with_runtime(b"\xEF\xBB\xBF\n <!doctype html><p>hi", &tag);
        assert!(bom.starts_with(format!("\u{FEFF}\n <!doctype html>{tag}<p>").as_bytes()));
        let none = with_runtime(b"<p>hi", &tag);
        assert!(none.starts_with(tag.as_bytes()) && none.ends_with(b"<p>hi"));
        // A "<head" in a comment or a string before the real head changes nothing.
        let comment = with_runtime(
            b"<!doctype html><!-- <head> --><script>'<head>'</script>",
            &tag,
        );
        assert!(comment.starts_with(format!("<!doctype html>{tag}<!--").as_bytes()));
        // Comments and an XML prolog before the doctype: after the doctype still (no quirks mode).
        let lead = with_runtime(
            b"<?xml version=\"1.0\"?>\n<!-- a -- b -->\n<!DOCTYPE html><p>",
            &tag,
        );
        assert!(lead.starts_with(
            format!("<?xml version=\"1.0\"?>\n<!-- a -- b -->\n<!DOCTYPE html>{tag}<p>").as_bytes()
        ));
        // Not UTF-8 (Latin-1): left as it was.
        let latin = with_runtime(b"<!doctype html><meta charset=iso-8859-1><p>\xE9", &tag);
        assert!(latin.ends_with(b"<p>\xE9"));
        // Short: the page's <meta charset> stays well within the first 1024 bytes.
        assert!(tag.len() < 200, "{}", tag.len());
        assert!(runtime(true, &boot(None)).contains("RTCPeerConnection"));
        assert!(!runtime(false, &boot(None)).contains("RTCPeerConnection"));
    }

    #[test]
    fn a_page_with_network_access_off_has_no_connecting_links_in_its_markup() {
        let page = no_hints(b"<head><LINK rel=\"PreConnect dns-prefetch\" href=//x.example><link rel=stylesheet href=a.css><p>preconnect</p>");
        assert_eq!(
            String::from_utf8(page).unwrap(),
            "<head><LINK rel=\"no-PreConnect no-dns-prefetch\" href=//x.example><link rel=stylesheet href=a.css><p>preconnect</p>"
        );
        assert!(runtime(true, &boot(None)).contains("preconnect|dns-prefetch|prerender"));
        assert!(!runtime(false, &boot(None)).contains("dns-prefetch"));
    }

    #[test]
    fn a_page_with_network_access_off_has_no_frames_in_its_markup() {
        let page = no_hints(b"<IFRAME src=a.html></IFRAME><iframe srcdoc=x></iframe><frameset><frame></frameset><object data=a></object><embed src=b><p>iframe <iframes> <frame-x>");
        assert_eq!(
            String::from_utf8(page).unwrap(),
            "<no-IFRAME src=a.html></no-IFRAME><no-iframe srcdoc=x></no-iframe><no-frameset><no-frame></no-frameset><no-object data=a></no-object><no-embed src=b><p>iframe <iframes> <frame-x>"
        );
        // Only the markup's tags: not a script's strings, a style, a comment or an attribute's value.
        let page = no_frames(b"<script>w('<iframe>')</script><Script type=x>'<object'</SCRIPT><style>a::after{content:'<embed>'}</style><!-- <iframe> --><p data-x=\"<iframe>\" title='<frame>'>a < b</p><iframe>");
        assert_eq!(
            String::from_utf8(page).unwrap(),
            "<script>w('<iframe>')</script><Script type=x>'<object'</SCRIPT><style>a::after{content:'<embed>'}</style><!-- <iframe> --><p data-x=\"<iframe>\" title='<frame>'>a < b</p><no-iframe>"
        );
        assert!(runtime(true, &boot(None)).contains("no frames in a page with network access off"));
        assert!(
            rtc_off_script().contains("__termpaperNoHints")
                && rtc_off_script().contains("createElementNS")
        );
    }

    #[test]
    fn frames_are_found_where_the_html_parser_finds_them() {
        let renamed = |html: &str| String::from_utf8(no_frames(html.as_bytes())).unwrap();
        // `<!-->` and `<!--->` are whole comments: the frame after them is markup.
        assert_eq!(renamed("<!--><iframe>"), "<!--><no-iframe>");
        assert_eq!(renamed("<!---><iframe>"), "<!---><no-iframe>");
        assert_eq!(renamed("<!-- x --!><iframe>"), "<!-- x --!><no-iframe>");
        assert_eq!(renamed("<!-- <iframe> -->"), "<!-- <iframe> -->");
        // A quote opens a value only after `=`: elsewhere it is part of a name or an unquoted value.
        assert_eq!(renamed("<p a\"b><iframe>"), "<p a\"b><no-iframe>");
        assert_eq!(renamed("<p a=b\"c><iframe>"), "<p a=b\"c><no-iframe>");
        assert_eq!(
            renamed("<p a = '<iframe>'><iframe>"),
            "<p a = '<iframe>'><no-iframe>"
        );
        assert_eq!(renamed("<p a=\"x>\"><iframe>"), "<p a=\"x>\"><no-iframe>");
        // Raw text: as it is, to its end tag (and not a longer name's).
        assert_eq!(
            renamed("<textarea><iframe></textarea><iframe>"),
            "<textarea><iframe></textarea><no-iframe>"
        );
        assert_eq!(
            renamed("<style><iframe></styles></style><iframe>"),
            "<style><iframe></styles></style><no-iframe>"
        );
        assert_eq!(
            renamed("<noscript><iframe></noscript><embed>"),
            "<noscript><iframe></noscript><no-embed>"
        );
        assert_eq!(renamed("<plaintext><iframe>"), "<plaintext><iframe>");
        // A script's escapes: `<!--<script>` hides a `</script>`, which then does not end it.
        assert_eq!(
            renamed("<script><!--<script></script><iframe>--></script><iframe>"),
            "<script><!--<script></script><iframe>--></script><no-iframe>"
        );
        assert_eq!(
            renamed("<script>'</scripts>'</script><iframe>"),
            "<script>'</scripts>'</script><no-iframe>"
        );
        // A frame in a frame: both renamed (the outer one's content is markup once it is no frame).
        assert_eq!(
            renamed("<iframe><iframe src=a></iframe>"),
            "<no-iframe><no-iframe src=a></no-iframe>"
        );
        // A frame's end tag, and one written in capitals with a slash.
        assert_eq!(renamed("<IFRAME/></Iframe >"), "<no-IFRAME/></no-Iframe >");
        // A declaration or an instruction is not a tag.
        assert_eq!(
            renamed("<?x <iframe ?><!DOCTYPE html><iframe>"),
            "<?x <iframe ?><!DOCTYPE html><no-iframe>"
        );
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
    fn every_response_of_a_page_carries_its_policy() {
        let root = folder();
        let o = opened(
            "w-policy",
            &root.join("index.html").to_string_lossy(),
            false,
        )
        .unwrap();
        assert!(o.served);
        let token = path_of(&o)
            .trim_start_matches('/')
            .split('/')
            .next()
            .unwrap()
            .to_string();
        assert!(token.starts_with(OFFLINE_MARK));
        for path in [
            "index.html",
            "x.svg",
            "w.js",
            "sub/a%20b.css",
            "video.webm",
            "missing",
            RUNTIME_PATH,
        ] {
            let r = respond("w-policy", &format!("/{token}/{path}"), None);
            let policy = r
                .headers()
                .get("Content-Security-Policy")
                .map(|v| v.to_str().unwrap().to_string());
            assert_eq!(policy, Some(offline_policy(&token)), "{path}");
            assert_eq!(
                r.headers()
                    .get("X-Content-Type-Options")
                    .map(|v| v.to_str().unwrap()),
                Some("nosniff"),
                "{path}"
            );
        }
        let r = respond("w-policy", &format!("/{token}/x.svg"), None);
        assert_eq!(r.headers().get("Content-Type").unwrap(), "image/svg+xml");
        assert_eq!(r.headers().get("X-DNS-Prefetch-Control").unwrap(), "off");
        let page = respond("w-policy", &format!("/{token}/index.html"), None);
        let body = String::from_utf8_lossy(page.body()).to_string();
        assert!(body.starts_with(&format!("<!DOCTYPE html>{}", runtime_tag(&token))));
        assert!(
            respond("w-policy", &format!("/{token}/{RUNTIME_PATH}"), None).status()
                == StatusCode::OK
        );
        forget("w-policy");
    }

    #[test]
    fn a_panes_page_is_served_to_its_window_beside_the_windows_own_and_goes_with_it() {
        let root = folder();
        let source = root.join("index.html").to_string_lossy().into_owned();
        let own = opened("w-panes", &source, false).unwrap();
        let pane = slot("w-panes", Some("p-1")).unwrap();
        let panes = opened(&pane, &source, false).unwrap();
        assert_ne!(path_of(&own), path_of(&panes));
        for o in [&own, &panes] {
            assert_eq!(
                respond("w-panes", &path_of(o), None).status(),
                StatusCode::OK
            );
            assert!(frame_allowed("w-panes", &o.url));
            // Not another window's, nor one whose label begins the same.
            assert_eq!(
                respond("w-panes-2", &path_of(o), None).status(),
                StatusCode::NOT_FOUND
            );
            assert!(!frame_allowed("w-panes-2", &o.url));
        }
        assert_eq!(slot("w", Some("a/b")), None);
        assert_eq!(slot("w", Some("")), None);
        // The pane's page closed: the window's stays.
        close(&pane);
        assert_eq!(
            respond("w-panes", &path_of(&panes), None).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            respond("w-panes", &path_of(&own), None).status(),
            StatusCode::OK
        );
        let again = opened(&pane, &source, false).unwrap();
        forget("w-panes");
        assert_eq!(
            respond("w-panes", &path_of(&again), None).status(),
            StatusCode::NOT_FOUND
        );
        assert!(!lock().pages.keys().any(|k| of_window(k, "w-panes")));
    }

    #[test]
    fn a_window_is_served_its_own_page_only() {
        let root = folder();
        let source = root.join("index.html");
        let o = opened("w-serve", &source.to_string_lossy(), false).unwrap();
        let path = path_of(&o);
        assert!(path.ends_with("/index.html"));
        assert_eq!(respond("w-serve", &path, None).status(), StatusCode::OK);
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
        assert_eq!(
            respond("w-serve", &format!("/{token}/.env"), None).status(),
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
        assert!(frame_allowed("w-serve", &o.url));
        assert!(!frame_allowed("w-serve", "http://127.0.0.1:8000/"));
        assert!(!frame_allowed("w-other", &o.url));
        // Opened again: the old token is gone; network on, the policy lets it out.
        let again = opened("w-serve", &source.to_string_lossy(), true).unwrap();
        assert_eq!(
            respond("w-serve", &path, None).status(),
            StatusCode::NOT_FOUND
        );
        let r = respond("w-serve", &path_of(&again), None);
        let policy = r
            .headers()
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(policy.contains("https:"));
        close("w-serve");
        assert!(!frame_allowed("w-serve", &again.url));
        forget("w-serve");
    }

    #[test]
    fn an_open_overtaken_by_a_later_one_or_a_close_changes_nothing() {
        let root = folder();
        let source = root.join("index.html").to_string_lossy().to_string();
        let broad = Broad::default();
        // An open begun, then another begun and finished before it: the first, finishing last, is dropped.
        let first = lock().next("w-race");
        let later = opened("w-race", &source, false).unwrap();
        let (page, _) =
            tauri::async_runtime::block_on(prepare(&source, false, None, &broad)).unwrap();
        {
            let mut w = lock();
            assert!(!w.current("w-race", first));
            if w.current("w-race", first) {
                w.pages.insert("w-race".into(), page);
            }
        }
        assert_eq!(
            respond("w-race", &path_of(&later), None).status(),
            StatusCode::OK
        );
        // A failure overtaken by a later open forgets nothing.
        let failing = lock().next("w-race");
        let good = opened("w-race", &source, false).unwrap();
        assert!(!lock().current("w-race", failing));
        assert_eq!(
            respond("w-race", &path_of(&good), None).status(),
            StatusCode::OK
        );
        // An open the user's close overtook puts nothing back.
        let before_close = lock().next("w-race");
        close("w-race");
        assert!(!lock().current("w-race", before_close));
        assert!(!lock().pages.contains_key("w-race"));
        // Through open itself: one that fails, later than a good one, removes the page only when current.
        assert!(opened("w-race", "/no/such/page.html", false).is_err());
        assert!(!lock().pages.contains_key("w-race"));
        forget("w-race");
    }

    #[test]
    fn a_network_page_with_network_on_loads_from_its_hosts_in_the_wrapper() {
        // Nothing listens on port 9: the redirects cannot be asked, and its own host stands alone.
        let o = opened("w-wrap", "http://127.0.0.1:9/page.html?x=1", true).unwrap();
        assert!(!o.served);
        let r = respond("w-wrap", &path_of(&o), None);
        let body = String::from_utf8_lossy(r.body()).to_string();
        assert!(body.contains("src=\"http://127.0.0.1:9/page.html?x=1\""));
        assert!(!body.contains("<script"));
        assert!(body.contains("sandbox=\"allow-scripts\" "));
        let policy = r
            .headers()
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert_eq!(
            policy,
            "default-src 'none'; style-src 'unsafe-inline'; frame-src http://127.0.0.1:9 https://127.0.0.1:9; sandbox allow-scripts"
        );
        assert!(frame_allowed("w-wrap", "http://127.0.0.1:9/page.html?x=1"));
        assert!(frame_allowed("w-wrap", "https://127.0.0.1:9/other"));
        assert!(!frame_allowed("w-wrap", "http://127.0.0.1:9999/"));
        assert!(!frame_allowed("w-wrap", "https://example.com/"));
        // Its redirect's host is one of its hosts too.
        if let Some(Page {
            source: Source::Wrapper { hosts, .. },
            ..
        }) = lock().pages.get_mut("w-wrap")
        {
            hosts.push("www.example.com".into());
        }
        assert!(frame_allowed("w-wrap", "https://www.example.com/"));
        // Off, a network page is never let through.
        lock().pages.get_mut("w-wrap").unwrap().network = false;
        assert!(!frame_allowed("w-wrap", "http://127.0.0.1:9/page.html?x=1"));
        forget("w-wrap");
    }

    #[test]
    fn a_redirect_from_the_network_to_this_machine_is_refused() {
        let u = |s: &str| tauri::Url::parse(s).unwrap();
        for private in [
            "http://127.0.0.1/",
            "http://192.168.1.1/",
            "http://169.254.169.254/",
            "http://localhost:8/",
            "http://[::1]/",
            "http://10.0.0.2/",
            "http://[::ffff:127.0.0.1]/",
            "http://[::ffff:c0a8:101]/",
            "http://100.64.0.1/",
            "http://100.127.255.254/",
            "http://0.1.2.3/",
            "http://[fd00::1]/",
        ] {
            assert!(private_host(&u(private)), "{private}");
        }
        for public in [
            "https://example.com/",
            "http://8.8.8.8/",
            "http://100.128.0.1/",
            "http://[2001:4860::8888]/",
        ] {
            assert!(!private_host(&u(public)), "{public}");
        }
    }

    #[test]
    fn a_page_on_the_network_reaches_no_local_address_by_name() {
        use reqwest::dns::Resolve;
        let lookup = |local: bool| {
            tauri::async_runtime::block_on(async move {
                Lookup { local }
                    .resolve("localhost".parse().unwrap())
                    .await
                    .map(|a| a.count())
                    .map_err(|e| e.to_string())
            })
        };
        // `localhost` is this machine: dropped unless the page's own address was local.
        assert!(lookup(false)
            .unwrap_err()
            .contains("no address on the network"));
        assert!(lookup(true).unwrap() > 0);
        assert!(tauri::async_runtime::block_on(local_address(
            &tauri::Url::parse("http://localhost:9/").unwrap()
        )));
    }

    #[test]
    fn the_wrapper_escapes_its_url() {
        assert_eq!(
            escape_attribute("a&b'c\"d<e>"),
            "a&amp;b&#39;c&quot;d&lt;e&gt;"
        );
        let url = tauri::Url::parse("https://example.com/?a=1&b='2'").unwrap();
        let body = String::from_utf8(wrapper(&url)).unwrap();
        assert!(body.contains("?a=1&amp;b="), "{body}");
        // It hands the page the scheme its frame is given (Settings' Theme).
        assert!(body.contains("color-scheme:light dark"), "{body}");
    }

    #[test]
    fn webrtc_is_taken_out_of_offline_pages_and_programs_pages_only() {
        let s = rtc_off_script();
        assert!(s.contains(&format!("{}/{OFFLINE_MARK}", base())));
        assert!(s.contains("about:srcdoc") && s.contains("RTCPeerConnection"));
    }
}
