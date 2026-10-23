//! The frontend's warnings and errors, in the app's log (`termpaper.log`, applog.rs): the `log` command,
//! which src/log.ts calls. A release build has no console to see them in.
//!
//! Who can call it. A program's page is a sandboxed frame. On Windows wry gives every frame Tauri's IPC
//! script and invoke key, but the frame's policy (`connect-src 'none'`) refuses the IPC protocol, and
//! WebView2 delivers no `postMessage` from a frame (`frameCannotInvoke` in the app suite tries both); on
//! macOS and Linux Tauri gives the script and key to the main frame only, and drops a request without the
//! key. Those are the barriers. `caller_allowed` is defence in depth: the window must be on the app's own
//! page, and a request that names an Origin must name the app's. That check holds on the IPC protocol
//! (the engine sets Origin, and Tauri itself refuses one that is not a URL, such as a sandboxed frame's
//! `null`), not on the `postMessage` path, where the headers are the page's own. Tauri's app ACL, with
//! capabilities for local origins, would refuse frames in Rust as well (backlog).
//!
//! What a window may write is bounded, so neither a program (whose bad messages the frontend reports) nor
//! a loop in the app can flood the log or silence it:
//! - a line is one line (control, line-separator and bidi characters escaped), its source and message cut
//!   to `MAX_SOURCE_CHARS` and `MAX_MESSAGE_CHARS`;
//! - the same line again from the same window and source is not written: a count is, when another line
//!   comes or every `REPEAT_REPORT` (`the line before repeated N times`);
//! - each window and source has its own buckets, one for warnings and one for errors (`BURST` lines at
//!   once, then `REFILL_PER_SECOND`), so one source spends only its own; lines a bucket drops are counted
//!   and said with that source's next line;
//! - past `MAX_RUN_BYTES` in a run, one notice is written, and then only errors, one each `SLOW_ERRORS`.
//!
//! The frontend never sends terminal contents or anything a program sent (src/log.ts): this side cannot
//! tell, so it is the caller's rule.

use serde::Deserialize;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A message longer than this (in characters) is cut, and says so.
pub const MAX_MESSAGE_CHARS: usize = 2000;
/// A source (or window label) longer than this is cut.
pub const MAX_SOURCE_CHARS: usize = 32;
/// Lines a window's source may write at once, of each level, after a quiet spell.
pub const BURST: f64 = 20.0;
/// Lines a second it may write of each level, once its burst is spent.
pub const REFILL_PER_SECOND: f64 = 1.0;
/// While the same line keeps coming, how often its count is written.
pub const REPEAT_REPORT: Duration = Duration::from_secs(60);
/// Frontend bytes in one run before only errors are written (applog moves a log over 1 MiB aside at the
/// next start).
pub const MAX_RUN_BYTES: u64 = 4 * 1024 * 1024;
/// Past `MAX_RUN_BYTES`: one error line each this long, at most.
pub const SLOW_ERRORS: Duration = Duration::from_secs(10);
/// Window and source pairs kept apart; past them, the rest share one set of buckets.
pub const MAX_KEYS: usize = 256;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Warn,
    Error,
}

impl Level {
    fn name(self) -> &'static str {
        match self {
            Level::Warn => "warn",
            Level::Error => "error",
        }
    }
}

/// A token bucket: `BURST` lines, refilled at `REFILL_PER_SECOND`.
#[derive(Debug)]
struct Bucket {
    tokens: f64,
    at: Instant,
}

impl Bucket {
    fn new(now: Instant) -> Self {
        Self {
            tokens: BURST,
            at: now,
        }
    }

    fn take(&mut self, now: Instant) -> bool {
        let elapsed = now.saturating_duration_since(self.at).as_secs_f64();
        self.tokens = (self.tokens + elapsed * REFILL_PER_SECOND).min(BURST);
        self.at = now;
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

/// One window and source: its buckets, the last line it wrote and how often it came again since, and the
/// lines its buckets dropped.
#[derive(Debug)]
struct Source {
    warn: Bucket,
    error: Bucket,
    last: Option<(Level, String)>,
    repeats: u64,
    repeats_since: Instant,
    dropped: u64,
}

/// Decides what the frontend's lines write (`admit`). Time is given, so tests drive it.
#[derive(Debug, Default)]
pub struct Limiter {
    sources: HashMap<(String, String), Source>,
    bytes: u64,
    over: bool,
    last_slow: Option<Instant>,
}

impl Limiter {
    /// The lines to write for one call (none, the line, or the line after what it says about the ones
    /// before), as they go into the log.
    pub fn admit(
        &mut self,
        now: Instant,
        level: Level,
        window: &str,
        source: &str,
        message: &str,
    ) -> Vec<String> {
        let window = one_line(window, MAX_SOURCE_CHARS);
        let source = one_line(source, MAX_SOURCE_CHARS);
        let message = one_line(message, MAX_MESSAGE_CHARS);
        let prefix = format!("frontend {} [{window}] {source}:", level.name());
        let body = format!("{prefix} {message}");
        if self.over {
            return self.slow_error(now, level, body);
        }
        let mut key = (window, source);
        if !self.sources.contains_key(&key) && self.sources.len() >= MAX_KEYS {
            key = ("*".into(), "*".into());
        }
        let s = self.sources.entry(key.clone()).or_insert_with(|| Source {
            warn: Bucket::new(now),
            error: Bucket::new(now),
            last: None,
            repeats: 0,
            repeats_since: now,
            dropped: 0,
        });
        let tag = format!("frontend [{}] {}:", key.0, key.1);
        let mut lines = Vec::new();
        if s.last.as_ref() == Some(&(level, message.clone())) {
            s.repeats += 1;
            if now.saturating_duration_since(s.repeats_since) >= REPEAT_REPORT {
                lines.push(repeated(&tag, s.repeats));
                s.repeats = 0;
                s.repeats_since = now;
            }
            return self.within_budget(lines);
        }
        let bucket = match level {
            Level::Warn => &mut s.warn,
            Level::Error => &mut s.error,
        };
        if !bucket.take(now) {
            s.dropped += 1;
            return Vec::new();
        }
        if s.repeats > 0 {
            lines.push(repeated(&tag, s.repeats));
        }
        if s.dropped > 0 {
            lines.push(format!(
                "{tag} {} line(s) dropped (too many at once)",
                s.dropped
            ));
        }
        lines.push(body);
        s.last = Some((level, message));
        s.repeats = 0;
        s.repeats_since = now;
        s.dropped = 0;
        self.within_budget(lines)
    }

    /// `lines`, as far as the run's bytes allow: the first line past them is replaced by the notice.
    fn within_budget(&mut self, lines: Vec<String>) -> Vec<String> {
        let mut out = Vec::new();
        for line in lines {
            let len = line.len() as u64 + 1;
            if self.bytes + len > MAX_RUN_BYTES {
                self.over = true;
                out.push(format!(
                    "frontend: {} MiB logged this run; from now on only errors, one each {} s",
                    MAX_RUN_BYTES / (1024 * 1024),
                    SLOW_ERRORS.as_secs()
                ));
                break;
            }
            self.bytes += len;
            out.push(line);
        }
        out
    }

    /// Past the run's bytes: an error, if none was written for `SLOW_ERRORS`.
    fn slow_error(&mut self, now: Instant, level: Level, body: String) -> Vec<String> {
        if level != Level::Error
            || self
                .last_slow
                .is_some_and(|at| now.saturating_duration_since(at) < SLOW_ERRORS)
        {
            return Vec::new();
        }
        self.last_slow = Some(now);
        vec![body]
    }
}

fn repeated(tag: &str, n: u64) -> String {
    format!("{tag} the line before repeated {n} time(s)")
}

/// The run's limiter, as app state.
#[derive(Default)]
pub struct FrontendLog(Mutex<Limiter>);

/// Characters a viewer may show as a line break or use to reorder the text around them: escaped too.
fn breaks_or_reorders(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{2028}' | '\u{2029}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
        )
}

/// `text` on one line, at most `max` characters: control, line-separator and bidi characters escaped
/// (`\n`, `\u{1b}`, `\u{2028}`), and a cut one ends with `…`.
fn one_line(text: &str, max: usize) -> String {
    let mut out = String::new();
    for (count, c) in text.chars().enumerate() {
        if count >= max {
            out.push('…');
            break;
        }
        if c.is_control() {
            let _ = write!(out, "{}", c.escape_default());
        } else if breaks_or_reorders(c) {
            let _ = write!(out, "{}", c.escape_unicode());
        } else {
            out.push(c);
        }
    }
    out
}

/// Whether a call may write (defence in depth; the module doc says what keeps frames out): from a window on
/// the app's own page (`engine::window_url_allowed`), and when the request names its origin, the app's.
pub fn caller_allowed(origin: Option<&str>, window: &tauri::Url, dev: Option<&tauri::Url>) -> bool {
    let app_page = |url: &tauri::Url| {
        url.as_str() != "about:blank" && crate::engine::window_url_allowed(url, dev)
    };
    app_page(window)
        && match origin {
            None => true,
            Some(origin) => tauri::Url::parse(origin).is_ok_and(|url| app_page(&url)),
        }
}

/// The request's Origin header, as `caller_allowed` takes it: one that is not text counts as `null`.
fn origin_of(headers: &tauri::http::HeaderMap) -> Option<&str> {
    headers
        .get(tauri::http::header::ORIGIN)
        .map(|v| v.to_str().unwrap_or("null"))
}

/// What the command does once the window is known: refuses a caller `caller_allowed` refuses, else writes
/// what the limiter admits through `write`.
#[allow(clippy::too_many_arguments)]
fn handle(
    limiter: &Mutex<Limiter>,
    now: Instant,
    headers: &tauri::http::HeaderMap,
    window_url: &tauri::Url,
    dev: Option<&tauri::Url>,
    label: &str,
    level: Level,
    source: &str,
    message: &str,
    mut write: impl FnMut(&str),
) -> Result<(), String> {
    if !caller_allowed(origin_of(headers), window_url, dev) {
        return Err("not the app's window".into());
    }
    let lines = limiter
        .lock()
        .unwrap_or_else(crate::applog::recovered)
        .admit(now, level, label, source, message);
    for line in &lines {
        write(line);
    }
    Ok(())
}

/// A warning or error of the frontend's (src/log.ts), into the app's log.
#[tauri::command]
pub fn log(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, FrontendLog>,
    level: Level,
    source: String,
    message: String,
) -> Result<(), String> {
    let dev = if cfg!(debug_assertions) {
        tauri::Manager::config(&window).build.dev_url.clone()
    } else {
        None
    };
    let url = window.url().map_err(|e| e.to_string())?;
    handle(
        &state.0,
        Instant::now(),
        request.headers(),
        &url,
        dev.as_ref(),
        window.label(),
        level,
        &source,
        &message,
        crate::applog::log,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> tauri::Url {
        tauri::Url::parse(s).unwrap()
    }

    /// A limiter and a clock the test moves.
    struct Run {
        l: Limiter,
        t: Instant,
    }

    impl Run {
        fn new() -> Self {
            Self {
                l: Limiter::default(),
                t: Instant::now(),
            }
        }
        fn at(&mut self, secs: u64) {
            self.t += Duration::from_secs(secs);
        }
        fn say(&mut self, level: Level, window: &str, source: &str, message: &str) -> Vec<String> {
            self.l.admit(self.t, level, window, source, message)
        }
        fn warn(&mut self, source: &str, message: &str) -> Vec<String> {
            self.say(Level::Warn, "main", source, message)
        }
    }

    #[test]
    fn a_line_is_one_line_with_its_level_window_and_source() {
        let mut r = Run::new();
        assert_eq!(
            r.warn("tab", "Could not restore a tab: gone"),
            ["frontend warn [main] tab: Could not restore a tab: gone"]
        );
        assert_eq!(
            r.say(Level::Error, "w2", "startup", "a\nb\r\x1b[31mc"),
            ["frontend error [w2] startup: a\\nb\\r\\u{1b}[31mc"]
        );
    }

    #[test]
    fn line_separators_and_bidi_controls_are_escaped() {
        let mut r = Run::new();
        let l = r.warn("x", "a\u{2028}b\u{2029}c\u{202E}d\u{2066}e\u{200F}f");
        assert_eq!(
            l,
            ["frontend warn [main] x: a\\u{2028}b\\u{2029}c\\u{202e}d\\u{2066}e\\u{200f}f"]
        );
        assert!(!l[0].contains(['\u{2028}', '\u{2029}', '\u{202E}', '\u{2066}', '\u{200F}']));
    }

    #[test]
    fn a_long_message_or_source_is_cut() {
        let mut r = Run::new();
        let long = "x".repeat(MAX_MESSAGE_CHARS + 500);
        let l = r.warn(&"s".repeat(100), &long).remove(0);
        let message = l.split(": ").nth(1).unwrap();
        assert_eq!(message.chars().count(), MAX_MESSAGE_CHARS + 1);
        assert!(message.ends_with('…'));
        assert!(l.contains(&format!(" {}…:", "s".repeat(MAX_SOURCE_CHARS))));
        // Characters, not bytes: a cut never splits one.
        let wide = "é".repeat(MAX_MESSAGE_CHARS + 1);
        assert!(r.warn("t", &wide)[0].ends_with("é…"));
        assert!(!r.warn("u", "short")[0].contains('…'));
    }

    #[test]
    fn a_source_has_a_burst_then_waits_for_the_refill_and_says_what_it_dropped() {
        let mut r = Run::new();
        for i in 0..BURST as usize {
            assert_eq!(r.warn("1338", &format!("m{i}")).len(), 1);
        }
        for i in 0..30 {
            assert!(r.warn("1338", &format!("d{i}")).is_empty());
        }
        r.at(1);
        assert_eq!(
            r.warn("1338", "next"),
            [
                "frontend [main] 1338: 30 line(s) dropped (too many at once)",
                "frontend warn [main] 1338: next"
            ]
        );
        assert!(r.warn("1338", "and").is_empty());
    }

    #[test]
    fn one_source_spending_its_burst_leaves_the_others_and_its_errors_heard() {
        let mut r = Run::new();
        for i in 0..1000 {
            r.warn("1338", &format!("bad {i}"));
        }
        assert_eq!(
            r.warn("session", "Could not save"),
            ["frontend warn [main] session: Could not save"]
        );
        assert_eq!(
            r.say(Level::Warn, "w2", "1338", "its own pane"),
            ["frontend warn [w2] 1338: its own pane"]
        );
        // The same source's errors have a bucket of their own (and say what its warnings dropped).
        assert_eq!(
            r.say(Level::Error, "main", "1338", "an error"),
            [
                "frontend [main] 1338: 980 line(s) dropped (too many at once)",
                "frontend error [main] 1338: an error"
            ]
        );
    }

    #[test]
    fn the_same_line_again_is_counted_not_written() {
        let mut r = Run::new();
        assert_eq!(r.warn("session", "save failed").len(), 1);
        for _ in 0..500 {
            assert!(r.warn("session", "save failed").is_empty());
        }
        // Another line says how often the one before came again.
        assert_eq!(
            r.warn("session", "saved"),
            [
                "frontend [main] session: the line before repeated 500 time(s)",
                "frontend warn [main] session: saved"
            ]
        );
        // A line that keeps coming has its count written once a REPEAT_REPORT.
        r.warn("session", "again");
        let mut said = Vec::new();
        for _ in 0..180 {
            r.at(1);
            said.extend(r.warn("session", "again"));
        }
        assert_eq!(
            said,
            [
                "frontend [main] session: the line before repeated 60 time(s)",
                "frontend [main] session: the line before repeated 60 time(s)",
                "frontend [main] session: the line before repeated 60 time(s)"
            ]
        );
        // Repeats spend no tokens: however many came, the source's burst is whole.
        for _ in 0..1000 {
            r.warn("session", "again");
        }
        for i in 0..BURST as usize {
            let lines = r.warn("session", &format!("n{i}"));
            assert_eq!(lines.len(), if i == 0 { 2 } else { 1 }, "{lines:?}");
        }
    }

    #[test]
    fn past_the_runs_bytes_one_notice_then_only_errors_slowly() {
        let mut r = Run::new();
        let big = "y".repeat(MAX_MESSAGE_CHARS);
        let mut written = 0u64;
        let mut notice = Vec::new();
        // Many sources, refilled each second: only the byte budget stops them.
        'outer: for second in 0..100_000 {
            r.at(1);
            for s in 0..50 {
                for line in r.warn(&format!("s{s}"), &format!("{second} {big}")) {
                    if line.starts_with("frontend: ") {
                        notice.push(line);
                        break 'outer;
                    }
                    written += line.len() as u64 + 1;
                }
            }
        }
        assert!(written <= MAX_RUN_BYTES && written > MAX_RUN_BYTES - 3 * MAX_MESSAGE_CHARS as u64);
        assert_eq!(
            notice,
            ["frontend: 4 MiB logged this run; from now on only errors, one each 10 s"]
        );
        assert!(r.warn("other", "a warning").is_empty());
        assert_eq!(r.say(Level::Error, "main", "startup", "e1").len(), 1);
        assert!(r.say(Level::Error, "main", "startup", "e2").is_empty());
        r.at(SLOW_ERRORS.as_secs());
        assert_eq!(
            r.say(Level::Error, "w3", "startup", "e3"),
            ["frontend error [w3] startup: e3"]
        );
    }

    #[test]
    fn sources_past_the_kept_ones_share_one_set_of_buckets() {
        let mut r = Run::new();
        for i in 0..MAX_KEYS {
            assert_eq!(r.warn(&format!("s{i}"), "m").len(), 1);
        }
        let mut written = 0;
        for i in 0..100 {
            written += r.warn(&format!("t{i}"), &format!("m{i}")).len();
        }
        assert_eq!(written, BURST as usize);
        assert_eq!(r.l.sources.len(), MAX_KEYS + 1);
    }

    #[test]
    fn only_the_apps_own_pages_may_log() {
        let app = url("http://tauri.localhost/index.html");
        let mac = url("tauri://localhost/index.html");
        let dev = url("http://localhost:1420/");
        // The IPC protocol's requests (Origin set by the engine), and the message path (none).
        assert!(caller_allowed(Some("http://tauri.localhost"), &app, None));
        assert!(caller_allowed(Some("tauri://localhost"), &mac, None));
        assert!(caller_allowed(None, &app, None));
        assert!(caller_allowed(
            Some("http://localhost:1420"),
            &url("http://localhost:1420/index.html"),
            Some(&dev)
        ));
        // A sandboxed frame's opaque origin, another site, nothing parseable.
        assert!(!caller_allowed(Some("null"), &app, None));
        assert!(!caller_allowed(Some("https://example.com"), &app, None));
        assert!(!caller_allowed(Some(""), &app, None));
        assert!(!caller_allowed(Some("http://localhost:1420"), &app, None));
        // A window that is not on the app's page.
        assert!(!caller_allowed(None, &url("about:blank"), None));
        assert!(!caller_allowed(
            Some("http://tauri.localhost"),
            &url("https://example.com/"),
            None
        ));
    }

    #[test]
    fn the_command_reads_the_requests_origin_and_writes_only_for_the_app() {
        use tauri::http::{header::ORIGIN, HeaderMap, HeaderValue};
        let limiter = Mutex::new(Limiter::default());
        let app = url("http://tauri.localhost/index.html");
        let written = std::cell::RefCell::new(Vec::new());
        let call = |headers: &HeaderMap, window: &tauri::Url, message: &str| {
            handle(
                &limiter,
                Instant::now(),
                headers,
                window,
                None,
                "main",
                Level::Warn,
                "tab",
                message,
                |l| written.borrow_mut().push(l.to_string()),
            )
        };
        let mut headers = HeaderMap::new();
        headers.insert(ORIGIN, HeaderValue::from_static("http://tauri.localhost"));
        assert!(call(&headers, &app, "1").is_ok());
        assert!(call(&HeaderMap::new(), &app, "2").is_ok()); // the message path: no Origin
        headers.insert(ORIGIN, HeaderValue::from_static("null"));
        assert_eq!(
            call(&headers, &app, "3"),
            Err("not the app's window".into())
        );
        // An Origin that is not text counts as null.
        headers.insert(ORIGIN, HeaderValue::from_bytes(&[0xff, 0xfe]).unwrap());
        assert!(call(&headers, &app, "4").is_err());
        assert!(call(&HeaderMap::new(), &url("https://example.com/"), "5").is_err());
        assert_eq!(
            *written.borrow(),
            ["frontend warn [main] tab: 1", "frontend warn [main] tab: 2"]
        );
    }
}
