//! The frontend's warnings and errors, in the app's log (`termpaper.log`, applog.rs): the `log` command,
//! which src/log.ts calls. A release build has no console to see them in.
//!
//! Only the app's own windows may call it (`caller_allowed`): a program's page (a sandboxed frame) cannot
//! reach the IPC protocol at all (self_test.rs says how), and if it could, its requests carry the opaque
//! origin `null`, which is refused here too. What a window may write is bounded, so a misbehaving page or
//! a loop in the app cannot flood the log: a line is one line (control characters escaped), its source
//! and message are cut to `MAX_SOURCE_CHARS` and `MAX_MESSAGE_CHARS`, and `Limiter` admits a burst of
//! `BURST` lines, then `REFILL_PER_SECOND` a second, and `RUN_LIMIT` in the whole run. Lines it drops are
//! counted and said with the next line it admits.
//!
//! The frontend never sends terminal contents or anything a program sent (src/log.ts): this side cannot
//! tell, so it is the caller's rule.

use serde::Deserialize;
use std::fmt::Write as _;
use std::sync::Mutex;
use std::time::Instant;

/// A message longer than this (in characters) is cut, and says so.
pub const MAX_MESSAGE_CHARS: usize = 2000;
/// A source longer than this is cut.
pub const MAX_SOURCE_CHARS: usize = 32;
/// Lines admitted at once after a quiet spell.
pub const BURST: f64 = 50.0;
/// Lines admitted a second, once a burst is spent.
pub const REFILL_PER_SECOND: f64 = 1.0;
/// Frontend lines in one run, at most (about the size at which applog moves the log aside).
pub const RUN_LIMIT: u64 = 5000;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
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

/// What `Limiter::admit` decides for one line.
#[derive(Debug, PartialEq, Eq)]
pub enum Admit {
    /// Write it, after saying how many lines were dropped since the last one written (if any).
    Write { dropped: u64 },
    /// Write it, and say that this run logs no more from the frontend.
    Last { dropped: u64 },
    /// Drop it.
    Drop,
}

/// A token bucket (`BURST` lines, refilled at `REFILL_PER_SECOND`) under a cap for the run (`RUN_LIMIT`).
#[derive(Debug)]
pub struct Limiter {
    tokens: f64,
    at: Option<Instant>,
    written: u64,
    dropped: u64,
}

impl Default for Limiter {
    fn default() -> Self {
        Self {
            tokens: BURST,
            at: None,
            written: 0,
            dropped: 0,
        }
    }
}

impl Limiter {
    pub fn admit(&mut self, now: Instant) -> Admit {
        if let Some(at) = self.at {
            let elapsed = now.saturating_duration_since(at).as_secs_f64();
            self.tokens = (self.tokens + elapsed * REFILL_PER_SECOND).min(BURST);
        }
        self.at = Some(now);
        if self.written >= RUN_LIMIT || self.tokens < 1.0 {
            self.dropped += 1;
            return Admit::Drop;
        }
        self.tokens -= 1.0;
        self.written += 1;
        let dropped = std::mem::take(&mut self.dropped);
        if self.written == RUN_LIMIT {
            Admit::Last { dropped }
        } else {
            Admit::Write { dropped }
        }
    }
}

/// The run's limiter, as app state.
#[derive(Default)]
pub struct FrontendLog(Mutex<Limiter>);

/// `text` on one line, at most `max` characters: control characters escaped (`\n`, `\u{1b}`), and a
/// cut one ends with `…`.
fn one_line(text: &str, max: usize) -> String {
    let mut out = String::new();
    for (count, c) in text.chars().enumerate() {
        if count >= max {
            out.push('…');
            break;
        }
        if c.is_control() {
            let _ = write!(out, "{}", c.escape_default());
        } else {
            out.push(c);
        }
    }
    out
}

/// The log line for one call: `frontend warn [main] tab: Could not …`.
pub fn line(level: Level, window: &str, source: &str, message: &str) -> String {
    format!(
        "frontend {} [{}] {}: {}",
        level.name(),
        one_line(window, MAX_SOURCE_CHARS),
        one_line(source, MAX_SOURCE_CHARS),
        one_line(message, MAX_MESSAGE_CHARS)
    )
}

/// Whether a call may write: from a window on the app's own page (`engine::window_url_allowed`), and
/// when the request names its origin (the IPC protocol's requests do; WebView2 and WebKit set it, a page
/// cannot), that origin is the app's too. A sandboxed frame's origin is `null`.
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

/// Writes `line` as the limiter allows, with what it says about dropped lines.
fn write(limiter: &Mutex<Limiter>, now: Instant, line: &str) {
    let admit = limiter
        .lock()
        .unwrap_or_else(crate::applog::recovered)
        .admit(now);
    let dropped = match admit {
        Admit::Drop => return,
        Admit::Write { dropped } | Admit::Last { dropped } => dropped,
    };
    if dropped > 0 {
        crate::applog::log(&format!(
            "frontend: {dropped} line(s) dropped (too many at once)"
        ));
    }
    crate::applog::log(line);
    if admit == (Admit::Last { dropped }) {
        crate::applog::log(&format!(
            "frontend: {RUN_LIMIT} lines this run; no more are logged"
        ));
    }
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
    let origin = request
        .headers()
        .get("Origin")
        .map(|v| v.to_str().unwrap_or("null"));
    let dev = if cfg!(debug_assertions) {
        tauri::Manager::config(&window).build.dev_url.clone()
    } else {
        None
    };
    let url = window.url().map_err(|e| e.to_string())?;
    if !caller_allowed(origin, &url, dev.as_ref()) {
        return Err("not the app's window".into());
    }
    write(
        &state.0,
        Instant::now(),
        &line(level, window.label(), &source, &message),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn url(s: &str) -> tauri::Url {
        tauri::Url::parse(s).unwrap()
    }

    #[test]
    fn a_line_is_one_line_with_its_level_window_and_source() {
        assert_eq!(
            line(Level::Warn, "main", "tab", "Could not restore a tab: gone"),
            "frontend warn [main] tab: Could not restore a tab: gone"
        );
        assert_eq!(
            line(Level::Error, "w2", "startup", "a\nb\r\x1b[31mc"),
            "frontend error [w2] startup: a\\nb\\r\\u{1b}[31mc"
        );
    }

    #[test]
    fn a_long_message_or_source_is_cut() {
        let long = "x".repeat(MAX_MESSAGE_CHARS + 500);
        let l = line(Level::Warn, "main", &"s".repeat(100), &long);
        let message = l.split(": ").nth(1).unwrap();
        assert_eq!(message.chars().count(), MAX_MESSAGE_CHARS + 1);
        assert!(message.ends_with('…'));
        assert!(l.contains(&format!(" {}…:", "s".repeat(MAX_SOURCE_CHARS))));
        // Characters, not bytes: a cut never splits one.
        let wide = "é".repeat(MAX_MESSAGE_CHARS + 1);
        assert!(line(Level::Warn, "main", "s", &wide).ends_with("é…"));
        assert!(!line(Level::Warn, "main", "s", "short").contains('…'));
    }

    #[test]
    fn a_burst_is_admitted_then_the_rest_waits_for_the_refill() {
        let mut l = Limiter::default();
        let t = Instant::now();
        for _ in 0..BURST as usize {
            assert_eq!(l.admit(t), Admit::Write { dropped: 0 });
        }
        for _ in 0..30 {
            assert_eq!(l.admit(t), Admit::Drop);
        }
        // A second later one more is admitted, and says what was dropped.
        let t = t + Duration::from_secs(1);
        assert_eq!(l.admit(t), Admit::Write { dropped: 30 });
        assert_eq!(l.admit(t), Admit::Drop);
        // A quiet spell refills the burst, no more.
        let t = t + Duration::from_secs(3600);
        for _ in 0..BURST as usize {
            assert!(matches!(l.admit(t), Admit::Write { .. }));
        }
        assert_eq!(l.admit(t), Admit::Drop);
    }

    #[test]
    fn a_loop_writes_at_most_the_run_limit() {
        let mut l = Limiter::default();
        let mut t = Instant::now();
        let mut written = 0u64;
        let mut last = 0;
        // A thousand lines a second for three hours.
        for _ in 0..(3 * 3600) {
            t += Duration::from_secs(1);
            for _ in 0..1000 {
                match l.admit(t) {
                    Admit::Write { .. } => written += 1,
                    Admit::Last { .. } => {
                        written += 1;
                        last += 1
                    }
                    Admit::Drop => {}
                }
            }
        }
        assert_eq!(written, RUN_LIMIT);
        assert_eq!(last, 1);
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
}
