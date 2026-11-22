//! The frontend's warnings and errors, and its info lines, in the app's log (`termpaper.log`, applog.rs):
//! the `log` command, which src/log.ts calls. A release build has no console to see them in. Info lines
//! are written by the same rule as the Rust side's (`applog::info_enabled`: dev and dev-harness builds, and
//! a release build with `TERMPAPER_LOG=info` or Settings' detailed log); otherwise they are not written.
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
//! - a line is one line (control, line-separator, bidi and zero-width characters escaped), its source and
//!   message cut to `MAX_SOURCE_CHARS` and `MAX_MESSAGE_CHARS`;
//! - the same line again from the same window and source is not written: a count is, when that pair's next
//!   line comes or every `REPEAT_REPORT` (`its previous line repeated N more times`);
//! - each window and source has its own buckets, one for warnings and one for errors (`BURST` lines at
//!   once, then `REFILL_PER_SECOND`), so one source spends only its own; lines a bucket drops are counted
//!   and said with that pair's next line. `MAX_KEYS` pairs are kept: the one used least recently is
//!   forgotten for a new one (saying any count it still had);
//! - the bytes of a rolling hour are bounded (`BYTES_PER_HOUR`, refilled as the hour goes): past them, one
//!   notice, then a trickle (one error each `TRICKLE_ERRORS`, one warning each `TRICKLE_WARNINGS`) until
//!   half the budget is back, when a line says how many were dropped meanwhile.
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
/// Bytes of frontend lines a rolling hour may hold (a bucket refilled at this an hour). About 12 MB a day
/// at worst; applog moves a log over 1 MiB aside as it is written (one old file kept). The Rust side's
/// lines have a budget of the same size of their own (applog.rs).
pub const BYTES_PER_HOUR: u64 = 512 * 1024;
/// Bytes of info lines a rolling hour may hold: a budget of their own, apart from the warnings' and errors'
/// (`BYTES_PER_HOUR`), so a busy info line never cuts what fails down to a trickle. Past it info lines
/// are dropped, and the next one written says how many. A release build's (asked for info lines); dev and
/// dev-harness builds, whose info lines the harness and the soak read, have `applog::INFO_BUDGET`'s.
pub const INFO_BYTES_PER_HOUR: u64 = 64 * 1024;
/// What applog adds before each line (time and process id), counted against the bytes.
pub const LOG_PREFIX_BYTES: u64 = 36;
/// Past the hour's bytes: one error each this long, at most, and one warning each `TRICKLE_WARNINGS`.
pub const TRICKLE_ERRORS: Duration = Duration::from_secs(30);
pub const TRICKLE_WARNINGS: Duration = Duration::from_secs(120);
/// Window and source pairs kept apart; a new one past them takes the place of the least recently used.
pub const MAX_KEYS: usize = 256;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// What a step did (a restore's window geometry): a bucket and an hourly budget of its own.
    Info,
    Warn,
    Error,
}

impl Level {
    fn name(self) -> &'static str {
        match self {
            Level::Info => "info",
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

/// One window and source: its buckets, the last line it wrote and how often it came again since, the
/// lines its buckets dropped, and when it was last used.
#[derive(Debug)]
struct Source {
    info: Bucket,
    warn: Bucket,
    error: Bucket,
    last: Option<(Level, String)>,
    repeats: u64,
    repeats_since: Instant,
    dropped: u64,
    used: Instant,
}

impl Source {
    fn new(now: Instant) -> Self {
        Self {
            info: Bucket::new(now),
            warn: Bucket::new(now),
            error: Bucket::new(now),
            last: None,
            repeats: 0,
            repeats_since: now,
            dropped: 0,
            used: now,
        }
    }

    /// What it has still to say: its repeats, then its drops (each reset).
    fn pending(&mut self, tag: &str) -> Vec<String> {
        let mut lines = Vec::new();
        if self.repeats > 0 {
            lines.push(repeated(tag, self.repeats));
            self.repeats = 0;
        }
        if self.dropped > 0 {
            lines.push(format!(
                "{tag} {} line(s) dropped (too many at once)",
                self.dropped
            ));
            self.dropped = 0;
        }
        lines
    }
}

/// The run's bytes: a bucket of `BYTES_PER_HOUR`, refilled over the hour, and the trickle past it.
#[derive(Debug)]
struct Budget {
    bytes: f64,
    at: Option<Instant>,
    over: bool,
    dropped: u64,
    last_error: Option<Instant>,
    last_warning: Option<Instant>,
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            bytes: BYTES_PER_HOUR as f64,
            at: None,
            over: false,
            dropped: 0,
            last_error: None,
            last_warning: None,
        }
    }
}

impl Budget {
    fn refill(&mut self, now: Instant) {
        if let Some(at) = self.at {
            let hours = now.saturating_duration_since(at).as_secs_f64() / 3600.0;
            self.bytes = (self.bytes + hours * BYTES_PER_HOUR as f64).min(BYTES_PER_HOUR as f64);
        }
        self.at = Some(now);
    }

    /// Past the budget: whether `level` may have its trickle's line now (it is counted dropped if not).
    fn trickle(&mut self, now: Instant, level: Level) -> bool {
        let (last, every) = match level {
            Level::Error => (&mut self.last_error, TRICKLE_ERRORS),
            // Info lines never reach the shared budget (`within_info_budget`).
            Level::Info | Level::Warn => (&mut self.last_warning, TRICKLE_WARNINGS),
        };
        if last.is_some_and(|at| now.saturating_duration_since(at) < every) {
            self.dropped += 1;
            return false;
        }
        *last = Some(now);
        true
    }
}

/// The info lines' bytes: `per_hour` (the build's, `applog::INFO_BUDGET`), refilled over the hour, and the
/// lines dropped past it.
#[derive(Debug)]
struct InfoBudget {
    per_hour: f64,
    bytes: f64,
    at: Option<Instant>,
    dropped: u64,
}

impl InfoBudget {
    fn new(per_hour: u64) -> Self {
        Self {
            per_hour: per_hour as f64,
            bytes: per_hour as f64,
            at: None,
            dropped: 0,
        }
    }
}

impl Default for InfoBudget {
    fn default() -> Self {
        Self::new(crate::applog::INFO_BUDGET)
    }
}

/// Decides what the frontend's lines write (`admit`). Time is given, so tests drive it.
#[derive(Debug, Default)]
pub struct Limiter {
    sources: HashMap<(String, String), Source>,
    budget: Budget,
    info: InfoBudget,
}

fn cost(line: &str) -> f64 {
    (line.len() as u64 + LOG_PREFIX_BYTES) as f64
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
        let body = format!("frontend {} [{window}] {source}: {message}", level.name());
        let tag = format!("frontend [{window}] {source}:");
        if level == Level::Info {
            let lines = self.admit_within(now, level, window, source, message, body, tag);
            return self.within_info_budget(now, lines);
        }
        self.budget.refill(now);
        if self.budget.over {
            if self.budget.bytes < BYTES_PER_HOUR as f64 / 2.0 {
                return if self.budget.trickle(now, level) {
                    vec![body]
                } else {
                    Vec::new()
                };
            }
            // Eased: back to the usual rules, after saying what the trickle left out.
            self.budget.over = false;
            let note = format!(
                "frontend: the hour's budget allows lines again; {} line(s) dropped meanwhile",
                std::mem::take(&mut self.budget.dropped)
            );
            let mut lines = vec![note];
            lines.extend(self.admit_within(now, level, window, source, message, body, tag));
            return self.within_budget(lines);
        }
        let lines = self.admit_within(now, level, window, source, message, body, tag);
        self.within_budget(lines)
    }

    /// The usual rules (the pair's repeats and buckets), before the bytes.
    #[allow(clippy::too_many_arguments)]
    fn admit_within(
        &mut self,
        now: Instant,
        level: Level,
        window: String,
        source: String,
        message: String,
        body: String,
        tag: String,
    ) -> Vec<String> {
        let mut lines = Vec::new();
        let key = (window, source);
        if !self.sources.contains_key(&key) && self.sources.len() >= MAX_KEYS {
            if let Some(oldest) = self
                .sources
                .iter()
                .min_by_key(|(_, s)| s.used)
                .map(|(k, _)| k.clone())
            {
                let mut gone = self.sources.remove(&oldest).expect("a key just found");
                lines.extend(gone.pending(&format!("frontend [{}] {}:", oldest.0, oldest.1)));
            }
        }
        let s = self.sources.entry(key).or_insert_with(|| Source::new(now));
        s.used = now;
        if s.last.as_ref() == Some(&(level, message.clone())) {
            s.repeats += 1;
            if now.saturating_duration_since(s.repeats_since) >= REPEAT_REPORT {
                lines.push(repeated(&tag, s.repeats));
                s.repeats = 0;
                s.repeats_since = now;
            }
            return lines;
        }
        let bucket = match level {
            Level::Info => &mut s.info,
            Level::Warn => &mut s.warn,
            Level::Error => &mut s.error,
        };
        if !bucket.take(now) {
            s.dropped += 1;
            return lines;
        }
        lines.extend(s.pending(&tag));
        lines.push(body);
        s.last = Some((level, message));
        s.repeats_since = now;
        lines
    }

    /// `lines`, as far as the hour's bytes allow: the first line past them is replaced by the notice.
    fn within_budget(&mut self, lines: Vec<String>) -> Vec<String> {
        let mut out = Vec::new();
        for line in lines {
            if cost(&line) > self.budget.bytes {
                self.budget.over = true;
                self.budget.dropped += 1;
                out.push(format!(
                    "frontend: over the hour's budget; until it eases, one error each {} s and one warning each {} s",
                    TRICKLE_ERRORS.as_secs(),
                    TRICKLE_WARNINGS.as_secs()
                ));
                break;
            }
            self.budget.bytes -= cost(&line);
            out.push(line);
        }
        out
    }
}

impl Limiter {
    /// An info call's `lines`, as far as the info lines' own hourly bytes allow; the rest dropped and
    /// counted, and said by the next one written.
    fn within_info_budget(&mut self, now: Instant, lines: Vec<String>) -> Vec<String> {
        let info = &mut self.info;
        if let Some(at) = info.at {
            let hours = now.saturating_duration_since(at).as_secs_f64() / 3600.0;
            info.bytes = (info.bytes + hours * info.per_hour).min(info.per_hour);
        }
        info.at = Some(now);
        let mut out = Vec::new();
        for line in lines {
            let note = (info.dropped > 0).then(|| {
                format!(
                    "frontend: {} info line(s) dropped (the hour's info budget)",
                    info.dropped
                )
            });
            let total = cost(&line) + note.as_deref().map_or(0.0, cost);
            if total > info.bytes {
                info.dropped += 1;
                continue;
            }
            info.bytes -= total;
            if let Some(note) = note {
                info.dropped = 0;
                out.push(note);
            }
            out.push(line);
        }
        out
    }
}

fn repeated(tag: &str, n: u64) -> String {
    format!("{tag} its previous line repeated {n} more time(s)")
}

/// The run's limiter, as app state.
#[derive(Default)]
pub struct FrontendLog(Mutex<Limiter>);

/// Characters a viewer may show as a line break, hide, or use to reorder the text around them (format
/// characters): escaped too.
fn breaks_or_reorders(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{00AD}'
                | '\u{061C}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{2028}'..='\u{202E}'
                | '\u{2060}'..='\u{2064}'
                | '\u{2066}'..='\u{206F}'
                | '\u{FEFF}'
                | '\u{FFF9}'..='\u{FFFB}'
        )
}

/// `text` on one line, at most `max` characters: control, line-separator, bidi and zero-width characters escaped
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
pub fn origin_of(headers: &tauri::http::HeaderMap) -> Option<&str> {
    headers
        .get(tauri::http::header::ORIGIN)
        .map(|v| v.to_str().unwrap_or("null"))
}

/// What the command does once the window is known: refuses a caller `caller_allowed` refuses, else writes
/// what the limiter admits through `write` (an info line only if `info_on`).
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
    info_on: bool,
    mut write: impl FnMut(&str),
) -> Result<(), String> {
    if !caller_allowed(origin_of(headers), window_url, dev) {
        return Err("not the app's window".into());
    }
    // Not written, and not counted against the limiter either.
    if level == Level::Info && !info_on {
        return Ok(());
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

/// An info line, warning or error of the frontend's (src/log.ts), into the app's log.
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
        crate::applog::info_enabled(),
        crate::applog::frontend_line,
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
        let l = r.warn(
            "x",
            "a\u{2028}b\u{2029}c\u{202E}d\u{2066}e\u{200F}f\u{61C}g\u{200B}h\u{FEFF}i",
        );
        assert_eq!(
            l,
            ["frontend warn [main] x: a\\u{2028}b\\u{2029}c\\u{202e}d\\u{2066}e\\u{200f}f\\u{61c}g\\u{200b}h\\u{feff}i"]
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
                "frontend [main] session: its previous line repeated 500 more time(s)",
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
                "frontend [main] session: its previous line repeated 60 more time(s)",
                "frontend [main] session: its previous line repeated 60 more time(s)",
                "frontend [main] session: its previous line repeated 60 more time(s)"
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
    fn past_the_hourly_bytes_one_notice_then_a_trickle_then_it_recovers() {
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
                    written += line.len() as u64 + LOG_PREFIX_BYTES;
                }
            }
        }
        // About an hour's worth (the budget refills as it goes), not more.
        assert!(
            written > BYTES_PER_HOUR && written < 2 * BYTES_PER_HOUR,
            "{written}"
        );
        assert_eq!(
            notice,
            ["frontend: over the hour's budget; until it eases, one error each 30 s and one warning each 120 s"]
        );
        // A trickle, of both levels.
        assert!(r.say(Level::Error, "main", "startup", "e1").len() == 1);
        assert!(r.say(Level::Error, "main", "startup", "e2").is_empty());
        assert_eq!(r.warn("session", "w1").len(), 1);
        assert!(r.warn("session", "w2").is_empty());
        r.at(TRICKLE_ERRORS.as_secs());
        assert_eq!(
            r.say(Level::Error, "w3", "startup", "e3"),
            ["frontend error [w3] startup: e3"]
        );
        assert!(r.warn("session", "w3").is_empty());
        r.at(TRICKLE_WARNINGS.as_secs());
        assert_eq!(r.warn("session", "w4").len(), 1);
        // An hour later the budget is back: lines are written again, and the first says what was dropped.
        r.at(3600);
        let back = r.warn("session", "w5");
        assert_eq!(back.len(), 2, "{back:?}");
        assert!(
            back[0].starts_with("frontend: the hour's budget allows lines again; "),
            "{back:?}"
        );
        assert_eq!(back[1], "frontend warn [main] session: w5");
    }

    #[test]
    // A release build (`cargo test --release`) has the release budget, tested above.
    #[cfg(any(debug_assertions, feature = "dev-harness"))]
    fn a_dev_builds_info_lines_have_the_harnesss_budget() {
        // Tests are a dev build: a soak's frontend info lines (a few KB an hour) are far under it.
        assert_eq!(
            Limiter::default().info.per_hour,
            crate::applog::INFO_BUDGET as f64
        );
        const { assert!(crate::applog::INFO_BUDGET >= 32 * INFO_BYTES_PER_HOUR) };
        let mut r = Run::new();
        let mut written = 0;
        for i in 0..2000 {
            r.at(1);
            written += r
                .say(
                    Level::Info,
                    "main",
                    &format!("s{}", i % 50),
                    &format!("{i} {}", "x".repeat(200)),
                )
                .len();
        }
        assert_eq!(written, 2000, "past 64 KB, still written");
    }

    #[test]
    fn info_lines_have_a_budget_of_their_own_and_leave_the_warnings_theirs() {
        // A release build's budget (asked for info lines).
        let mut r = Run::new();
        r.l.info = InfoBudget::new(INFO_BYTES_PER_HOUR);
        let big = "i".repeat(MAX_MESSAGE_CHARS);
        let mut written = 0u64;
        // An info line every 125 ms for two hours, as a busy frame's log line would.
        for tick in 0..(2 * 3600 * 8) {
            if tick % 8 == 0 {
                r.at(1);
            }
            for line in r.say(Level::Info, "main", "glyph", &format!("{tick} {big}")) {
                written += line.len() as u64 + LOG_PREFIX_BYTES;
            }
        }
        // Their own budget's worth over the two hours (it refills as it goes), not the warnings'.
        assert!(
            written > INFO_BYTES_PER_HOUR && written < 3 * INFO_BYTES_PER_HOUR,
            "{written}"
        );
        // The warnings' and errors' budget is untouched: a burst of each is written in full.
        for i in 0..BURST as usize {
            assert_eq!(r.warn("session", &format!("w{i}")).len(), 1);
            assert_eq!(
                r.say(Level::Error, "main", "startup", &format!("e{i}"))
                    .len(),
                1
            );
        }
        // An hour of quiet later, the next info line says how many were dropped.
        r.at(3600);
        let back = r.say(Level::Info, "main", "glyph", "again");
        assert!(
            back[0].starts_with("frontend: ")
                && back[0].ends_with(" info line(s) dropped (the hour's info budget)"),
            "{back:?}"
        );
        assert_eq!(back.last().unwrap(), "frontend info [main] glyph: again");
    }

    #[test]
    fn the_least_recently_used_pair_is_forgotten_and_windows_never_share() {
        let mut r = Run::new();
        for i in 0..MAX_KEYS {
            assert_eq!(r.say(Level::Warn, &format!("w{i}"), "tab", "m").len(), 1);
        }
        r.at(1);
        // A new window has buckets of its own, however many came before it.
        let mut written = 0;
        for i in 0..100 {
            written += r.say(Level::Warn, "new", "tab", &format!("m{i}")).len();
        }
        assert_eq!(written, BURST as usize);
        assert_eq!(r.l.sources.len(), MAX_KEYS);
        // Two windows saying the same line: both written.
        assert_eq!(
            r.say(Level::Warn, "a", "session", "Could not save").len(),
            1
        );
        assert_eq!(
            r.say(Level::Warn, "b", "session", "Could not save").len(),
            1
        );
        // A pair forgotten with a count pending says it as it goes.
        let mut r = Run::new();
        r.say(Level::Warn, "first", "tab", "same");
        r.say(Level::Warn, "first", "tab", "same");
        let mut out = Vec::new();
        for i in 0..MAX_KEYS {
            r.at(1);
            out.extend(r.say(Level::Warn, &format!("w{i}"), "tab", "m"));
        }
        assert!(
            out.contains(
                &"frontend [first] tab: its previous line repeated 1 more time(s)".to_string()
            ),
            "{out:?}"
        );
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
        let call_at = |level: Level,
                       info_on: bool,
                       headers: &HeaderMap,
                       window: &tauri::Url,
                       message: &str| {
            handle(
                &limiter,
                Instant::now(),
                headers,
                window,
                None,
                "main",
                level,
                "tab",
                message,
                info_on,
                |l| written.borrow_mut().push(l.to_string()),
            )
        };
        let call = |headers: &HeaderMap, window: &tauri::Url, message: &str| {
            call_at(Level::Warn, false, headers, window, message)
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
        // Info lines only where they are written (applog::info_enabled); warnings whatever it says.
        assert!(call_at(Level::Info, false, &HeaderMap::new(), &app, "6").is_ok());
        assert!(call_at(Level::Info, true, &HeaderMap::new(), &app, "7").is_ok());
        assert!(call_at(Level::Warn, true, &HeaderMap::new(), &app, "8").is_ok());
        assert_eq!(
            *written.borrow(),
            [
                "frontend warn [main] tab: 1",
                "frontend warn [main] tab: 2",
                "frontend info [main] tab: 7",
                "frontend warn [main] tab: 8"
            ]
        );
    }
}
