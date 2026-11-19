//! The app's log file, `termpaper.log` in the app's log folder
//! (`%LOCALAPPDATA%\com.termpaper.app\logs` on Windows): the only place the
//! log goes, on every platform and in every build (never stderr).
//!
//! Levels. Each line is `info`, `warn` or `error` (`info`, `warn`, `error`; the word follows the time and
//! process id: `2026-11-19 10:00:00.000Z [1234] warn capture: ...`). A release build writes warnings and
//! errors only; a dev build (`debug_assertions`) and a dev-harness build (the harness, the soak) write info
//! lines too, and so does a release build asked for them (for a bug report): `TERMPAPER_LOG=info` in its
//! environment, or Settings' "Detailed log (for bug reports)" (settings.json's `detailedLog`), which takes
//! effect at once (`set_detailed`, from config.rs's watch). The frontend's lines (frontend_log.rs) follow
//! the same rule: their info lines are written only when `info_enabled`.
//!
//! The run's start line (`started`) is info; a run that writes no info lines still writes it, just before
//! its first warning or error, so every run's lines say which version wrote them.
//!
//! Bounds. The Rust lines have an hourly byte budget of their own, the frontend's sizes
//! (`frontend_log::BYTES_PER_HOUR` for warnings and errors, `frontend_log::INFO_BYTES_PER_HOUR` for info
//! lines): past it, one notice, then a trickle of errors and warnings until half is back (info lines are
//! dropped and counted). The frontend's lines are bounded by its own limiter. And the file is moved aside
//! to `termpaper.log.old` (one kept) when it grows past `MAX_LOG_BYTES`, at the app's start and while it
//! runs; a process joining the app's log (`join`) never moves it.

use crate::frontend_log::{
    BYTES_PER_HOUR, INFO_BYTES_PER_HOUR, LOG_PREFIX_BYTES, TRICKLE_ERRORS, TRICKLE_WARNINGS,
};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// A log larger than this is moved to `termpaper.log.old`: at the app's start, and as it is written.
pub const MAX_LOG_BYTES: u64 = 1024 * 1024;

/// A line's level.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    /// What a step did (the display backend, a window's frame, a placement): written by dev and
    /// dev-harness builds, and by a release build asked for it (`info_enabled`).
    Info,
    /// Something went wrong and the app went on.
    Warn,
    /// Something failed: a window, a pane or the app itself.
    Error,
}

impl Level {
    /// As the line says it.
    pub fn name(self) -> &'static str {
        match self {
            Level::Info => "info",
            Level::Warn => "warn",
            Level::Error => "error",
        }
    }
}

/// Builds that write info lines whatever they are told: dev builds, and dev-harness builds (the harness
/// and the soak read them).
const INFO_BY_BUILD: bool = cfg!(debug_assertions) || cfg!(feature = "dev-harness");
/// Settings' "Detailed log (for bug reports)".
static INFO_BY_SETTING: AtomicBool = AtomicBool::new(false);
/// `TERMPAPER_LOG=info`, read once.
static INFO_BY_ENV: OnceLock<bool> = OnceLock::new();

/// Whether `TERMPAPER_LOG`'s value asks for info lines: `info` (any case, spaces around ignored).
pub fn info_asked(value: Option<&str>) -> bool {
    value.is_some_and(|v| v.trim().eq_ignore_ascii_case("info"))
}

/// Whether info lines are written: by the build, `TERMPAPER_LOG=info`, or the setting.
pub fn info_enabled() -> bool {
    INFO_BY_BUILD
        || INFO_BY_SETTING.load(Ordering::Relaxed)
        || *INFO_BY_ENV.get_or_init(|| info_asked(std::env::var("TERMPAPER_LOG").ok().as_deref()))
}

/// Whether settings.json's text asks for the detailed log (`"detailedLog": true`), or none when it is not
/// a JSON object (the setting is then left as it was: a hand edit not yet finished).
pub fn detailed_in_settings(json: &str) -> Option<bool> {
    let json = json.strip_prefix('\u{feff}').unwrap_or(json);
    let v = serde_json::from_str::<serde_json::Value>(json).ok()?;
    v.is_object()
        .then(|| v.get("detailedLog").and_then(serde_json::Value::as_bool) == Some(true))
}

/// Turns the setting's info lines on or off (at once: the next line follows it). A change is said, as an
/// info line, while info lines are written.
pub fn set_detailed(on: bool) {
    if INFO_BY_SETTING.load(Ordering::Relaxed) == on {
        return;
    }
    if !on {
        info("log: the detailed log is off (Settings); info lines stop, unless TERMPAPER_LOG=info or the build writes them");
    }
    INFO_BY_SETTING.store(on, Ordering::Relaxed);
    if on {
        info("log: the detailed log is on (Settings): info lines are written");
    }
}

/// An hour's bytes of lines: a bucket of `per_hour`, refilled as the hour goes. Of warnings and errors
/// (`admit`): past it a notice, then a trickle (one error each `TRICKLE_ERRORS`, one warning each
/// `TRICKLE_WARNINGS`) until half is back, when a line says how many were dropped meanwhile. Of info lines
/// (`admit_info`): past it the lines are dropped, and the next one written says how many.
#[derive(Debug)]
struct Budget {
    per_hour: f64,
    bytes: f64,
    at: Option<Instant>,
    over: bool,
    dropped: u64,
    last_error: Option<Instant>,
    last_warning: Option<Instant>,
}

/// What a line costs the budget: its bytes and what `write_line` puts before it.
fn cost(body: &str) -> f64 {
    (body.len() as u64 + LOG_PREFIX_BYTES) as f64
}

impl Budget {
    const fn new(per_hour: u64) -> Self {
        Self {
            per_hour: per_hour as f64,
            bytes: per_hour as f64,
            at: None,
            over: false,
            dropped: 0,
            last_error: None,
            last_warning: None,
        }
    }

    fn refill(&mut self, now: Instant) {
        if let Some(at) = self.at {
            let hours = now.saturating_duration_since(at).as_secs_f64() / 3600.0;
            self.bytes = (self.bytes + hours * self.per_hour).min(self.per_hour);
        }
        self.at = Some(now);
    }

    fn spend(&mut self, lines: &[String]) {
        self.bytes = (self.bytes - lines.iter().map(|l| cost(l)).sum::<f64>()).max(0.0);
    }

    /// Past the budget: whether `level`'s trickle has room for a line now (counted dropped if not).
    fn trickle(&mut self, now: Instant, level: Level) -> bool {
        let (last, every) = match level {
            Level::Error => (&mut self.last_error, TRICKLE_ERRORS),
            Level::Info | Level::Warn => (&mut self.last_warning, TRICKLE_WARNINGS),
        };
        if last.is_some_and(|at| now.saturating_duration_since(at) < every) {
            self.dropped += 1;
            return false;
        }
        *last = Some(now);
        true
    }

    /// A warning's or error's line `body`: the lines to write (notices, then the line), or none.
    fn admit(&mut self, now: Instant, level: Level, body: String) -> Vec<String> {
        self.refill(now);
        let mut lines = Vec::new();
        if self.over {
            if self.bytes < self.per_hour / 2.0 {
                return if self.trickle(now, level) {
                    vec![body]
                } else {
                    Vec::new()
                };
            }
            self.over = false;
            lines.push(format!(
                "warn log: the hour's budget allows lines again; {} line(s) dropped meanwhile",
                std::mem::take(&mut self.dropped)
            ));
        }
        if cost(&body) + lines.iter().map(|l| cost(l)).sum::<f64>() > self.bytes {
            self.over = true;
            lines.push(format!(
                "warn log: over the hour's budget; until it eases, one error each {} s and one warning each {} s",
                TRICKLE_ERRORS.as_secs(),
                TRICKLE_WARNINGS.as_secs()
            ));
            if self.trickle(now, level) {
                lines.push(body);
            }
            self.spend(&lines);
            return lines;
        }
        lines.push(body);
        self.spend(&lines);
        lines
    }

    /// An info line `body`: the lines to write (what was dropped before it, then it), or none.
    fn admit_info(&mut self, now: Instant, body: String) -> Vec<String> {
        self.refill(now);
        let note = (self.dropped > 0).then(|| {
            format!(
                "info log: {} info line(s) dropped (the hour's info budget)",
                self.dropped
            )
        });
        if cost(&body) + note.as_deref().map_or(0.0, cost) > self.bytes {
            self.dropped += 1;
            return Vec::new();
        }
        self.dropped = 0;
        let lines: Vec<String> = note.into_iter().chain([body]).collect();
        self.spend(&lines);
        lines
    }
}

/// The log: its file, where it is (for moving it aside; none for a process that joined the app's), its
/// size as written, the budgets of its Rust lines, and the start line not yet written.
struct Log {
    file: Option<File>,
    path: Option<PathBuf>,
    size: u64,
    budget: Budget,
    info: Budget,
    start: Option<String>,
}

impl Log {
    const fn new() -> Self {
        Self {
            file: None,
            path: None,
            size: 0,
            budget: Budget::new(BYTES_PER_HOUR),
            info: Budget::new(INFO_BYTES_PER_HOUR),
            start: None,
        }
    }

    /// Opens `dir/termpaper.log`, moving it aside first if `rotate` (and then while written).
    fn open_in(&mut self, dir: &Path, rotate: bool) -> std::io::Result<PathBuf> {
        let (path, file) = open(dir, rotate)?;
        self.size = file.metadata().map(|m| m.len()).unwrap_or(0);
        self.file = Some(file);
        self.path = rotate.then(|| path.clone());
        Ok(path)
    }

    /// The lines one call writes, as `level` and the budgets allow (`info_on`: whether info lines are).
    fn lines(&mut self, now: Instant, level: Level, message: &str, info_on: bool) -> Vec<String> {
        let body = format!("{} {message}", level.name());
        match level {
            Level::Info if !info_on => Vec::new(),
            Level::Info => self.info.admit_info(now, body),
            Level::Warn | Level::Error => self.budget.admit(now, level, body),
        }
    }

    /// Writes `bodies` as lines, after the start line if it is still to come.
    fn put_all(&mut self, bodies: &[String]) {
        if bodies.is_empty() {
            return;
        }
        if let Some(start) = self.start.take() {
            self.put(&start);
        }
        for body in bodies {
            self.put(body);
        }
    }

    /// `body` as a line of the log, to the file (if open); the file moved aside once past `MAX_LOG_BYTES`.
    fn put(&mut self, body: &str) {
        let line = format!(
            "{} [{}] {}\n",
            timestamp(SystemTime::now()),
            std::process::id(),
            body
        );
        if let Some(file) = self.file.as_mut() {
            if file.write_all(line.as_bytes()).is_ok() {
                self.size += line.len() as u64;
            }
            let _ = file.flush();
        }
        // The dev harness hears each line as it is written (nothing without the dev-harness feature).
        crate::dev_harness::log_line(line.trim_end());
        if self.size > MAX_LOG_BYTES {
            self.rotate();
        }
    }

    /// Moves the full log aside to `termpaper.log.old` (the one before it goes) and opens a new one. If
    /// the move fails, the log goes on in the same file and is tried again a quarter of the limit later.
    fn rotate(&mut self) {
        let Some(path) = self.path.clone() else {
            // A process that joined the app's log never moves it.
            self.size = 0;
            return;
        };
        let old = path.with_file_name("termpaper.log.old");
        // Closed first: Windows moves an open file only when it was opened to allow it.
        self.file = None;
        let moved = fs::rename(&path, &old).is_ok();
        match OpenOptions::new().create(true).append(true).open(&path) {
            Ok(file) => {
                self.size = if moved {
                    0
                } else {
                    file.metadata()
                        .map(|m| m.len())
                        .unwrap_or(0)
                        .saturating_sub(MAX_LOG_BYTES / 4)
                };
                self.file = Some(file);
            }
            Err(_) => self.size = 0,
        }
    }
}

static LOG: Mutex<Log> = Mutex::new(Log::new());

/// Times the run has said it went on after a panic: once at most.
pub(crate) static RECOVERY_NOTICES: AtomicUsize = AtomicUsize::new(0);
static RECOVERED: AtomicBool = AtomicBool::new(false);
const RECOVERY_NOTICE: &str =
    "a thread panicked holding a lock; going on with its data (said once per run)";

/// True the first time in the run a lock is recovered from poisoning (and
/// counts it): the notice is then due.
fn first_recovery() -> bool {
    let first = !RECOVERED.swap(true, Ordering::SeqCst);
    if first {
        RECOVERY_NOTICES.fetch_add(1, Ordering::SeqCst);
    }
    first
}

/// The data of a lock a thread panicked holding, to go on with; the first
/// time in the run, that is logged. For `lock().unwrap_or_else(recovered)`.
pub fn recovered<G>(poisoned: PoisonError<G>) -> G {
    let guard = poisoned.into_inner();
    if first_recovery() {
        warn(RECOVERY_NOTICE);
    }
    guard
}

/// Opens `dir/termpaper.log` for appending, after moving it aside if it has
/// grown past `MAX_LOG_BYTES`; it is moved aside again whenever it grows past
/// it while written. Returns the log's path.
pub fn init(dir: &Path) -> std::io::Result<PathBuf> {
    lock_log().open_in(dir, true)
}

/// Opens `dir/termpaper.log` for appending, never moving it aside: for a process
/// writing to the log of an app that runs (the app keeps writing to the file it
/// opened, which a move would take away). Returns the log's path.
pub fn join(dir: &Path) -> std::io::Result<PathBuf> {
    lock_log().open_in(dir, false)
}

/// The log in `dir`, opened for appending, moved aside first if `rotate` and it
/// has grown past `MAX_LOG_BYTES`.
fn open(dir: &Path, rotate: bool) -> std::io::Result<(PathBuf, File)> {
    fs::create_dir_all(dir)?;
    let path = dir.join("termpaper.log");
    if rotate
        && fs::metadata(&path)
            .map(|m| m.len() > MAX_LOG_BYTES)
            .unwrap_or(false)
    {
        let _ = fs::rename(&path, dir.join("termpaper.log.old"));
    }
    let file = OpenOptions::new().create(true).append(true).open(&path)?;
    Ok((path, file))
}

/// Writes one line of `level`, prefixed with the UTC time and the process id, as the level and the hour's
/// budget allow.
pub fn log(level: Level, message: &str) {
    let info_on = info_enabled();
    if level == Level::Info && !info_on {
        return;
    }
    let mut log = lock_log();
    let lines = log.lines(Instant::now(), level, message, info_on);
    log.put_all(&lines);
}

/// What a step did: written only where info lines are (`info_enabled`).
pub fn info(message: &str) {
    log(Level::Info, message);
}

/// Something went wrong and the app went on.
pub fn warn(message: &str) {
    log(Level::Warn, message);
}

/// Something failed.
pub fn error(message: &str) {
    log(Level::Error, message);
}

/// Why the app ended or cannot start (a panic, `could not start: `): an error line, never held back by
/// the budget, since a terminal's launch reads it (`spawn::detach::reason_in_log`).
pub fn fatal(message: &str) {
    lock_log().put_all(&[format!("error {message}")]);
}

/// The run's start line (info): written now where info lines are, else held and written just before the
/// run's first warning or error.
pub fn started(message: &str) {
    let mut log = lock_log();
    let body = format!("info {message}");
    if info_enabled() {
        log.start = None;
        log.put(&body);
    } else {
        log.start = Some(body);
    }
}

/// A frontend line, as frontend_log.rs's limiter admitted it (it bounds them itself; its level is in it).
pub fn frontend_line(line: &str) {
    lock_log().put_all(&[line.to_string()]);
}

/// The log's own lock. Not through `recovered`, which would log while
/// holding it: the notice is written here instead.
fn lock_log() -> std::sync::MutexGuard<'static, Log> {
    let mut notice = false;
    let mut log = LOG.lock().unwrap_or_else(|poisoned| {
        notice = first_recovery();
        poisoned.into_inner()
    });
    if notice {
        log.put_all(&[format!("warn {RECOVERY_NOTICE}")]);
    }
    log
}

/// The log at `path` from byte `from` on, and where it ends now (the next call's `from`). A log moved
/// aside since (shorter than `from` now) gives the rest of `termpaper.log.old` first, then the new file.
pub fn read_from(path: &Path, from: u64) -> Result<(String, u64), String> {
    let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let from = usize::try_from(from).unwrap_or(usize::MAX);
    let mut text = Vec::new();
    let start = if from > bytes.len() {
        if let Ok(old) = fs::read(path.with_file_name("termpaper.log.old")) {
            text.extend_from_slice(&old[from.min(old.len())..]);
        }
        0
    } else {
        from
    };
    text.extend_from_slice(&bytes[start..]);
    Ok((
        String::from_utf8_lossy(&text).into_owned(),
        bytes.len() as u64,
    ))
}

/// `YYYY-MM-DD HH:MM:SS.mmmZ` in UTC; a clock before 1970 counts as 1970, and one past the year 9999
/// (which `time` cannot show) gives the seconds since 1970.
fn timestamp(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let millis = since.subsec_millis();
    match i64::try_from(since.as_secs())
        .ok()
        .and_then(|secs| time::OffsetDateTime::from_unix_timestamp(secs).ok())
    {
        Some(t) => format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{millis:03}Z",
            t.year(),
            u8::from(t.month()),
            t.day(),
            t.hour(),
            t.minute(),
            t.second()
        ),
        None => format!("{}.{millis:03}s", since.as_secs()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "termpaper-applog-{name}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn timestamps_are_utc_dates_with_milliseconds() {
        assert_eq!(timestamp(UNIX_EPOCH), "1970-01-01 00:00:00.000Z");
        // 2024-02-29 13:45:07.250 UTC
        let t = UNIX_EPOCH + Duration::from_millis(1_709_214_307_250);
        assert_eq!(timestamp(t), "2024-02-29 13:45:07.250Z");
        let t = UNIX_EPOCH + Duration::from_secs(1_798_761_599); // 2026-12-31 23:59:59
        assert_eq!(timestamp(t), "2026-12-31 23:59:59.000Z");
        // A leap century and a plain one.
        let t = UNIX_EPOCH + Duration::from_secs(951_782_400); // 2000-02-29 00:00:00
        assert_eq!(timestamp(t), "2000-02-29 00:00:00.000Z");
        let t = UNIX_EPOCH + Duration::from_secs(4_107_542_399); // 2100-02-28 23:59:59
        assert_eq!(timestamp(t), "2100-02-28 23:59:59.000Z");
        assert_eq!(
            timestamp(UNIX_EPOCH - Duration::from_secs(1)),
            "1970-01-01 00:00:00.000Z"
        );
    }

    #[test]
    fn a_log_past_its_limit_is_moved_aside_only_by_its_own_app() {
        let dir = temp_dir("big");
        let path = dir.join("termpaper.log");
        let big = vec![b'x'; MAX_LOG_BYTES as usize + 1];
        fs::write(&path, &big).unwrap();
        let (joined, mut file) = open(&dir, false).unwrap();
        assert_eq!(joined, path);
        file.write_all(b"joined\n").unwrap();
        drop(file);
        assert!(
            !dir.join("termpaper.log.old").exists(),
            "a joining process moves nothing"
        );
        assert_eq!(fs::metadata(&path).unwrap().len(), big.len() as u64 + 7);
        let (_, file) = open(&dir, true).unwrap();
        drop(file);
        assert!(
            dir.join("termpaper.log.old").exists(),
            "the app's own start does"
        );
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_log_is_moved_aside_while_written_keeping_one_old_file() {
        let dir = temp_dir("rotate");
        let mut log = Log::new();
        let path = log.open_in(&dir, true).unwrap();
        let old = dir.join("termpaper.log.old");
        let body = format!("warn {}", "r".repeat(1000));
        // Lines until a move (the size as written drops): at the line that takes it past the limit.
        let fill = |log: &mut Log| {
            let mut lines = 0;
            loop {
                assert!(lines < 2000, "never moved aside");
                let size = log.size;
                log.put(&body);
                lines += 1;
                if log.size < size {
                    return lines;
                }
            }
        };
        let first = fill(&mut log);
        assert!(first > 1000, "{first} lines");
        assert!(old.exists(), "moved aside once past the limit");
        let old_len = fs::metadata(&old).unwrap().len();
        assert!(
            old_len > MAX_LOG_BYTES && old_len < MAX_LOG_BYTES + 2000,
            "{old_len}"
        );
        assert_eq!(fs::metadata(&path).unwrap().len(), 0, "a new file");
        log.put("info marker one");
        assert!(fs::read_to_string(&path)
            .unwrap()
            .contains("info marker one"));
        // Again: the new full log takes the old one's place; still one old file.
        fill(&mut log);
        log.put("info marker two");
        let old_text = fs::read_to_string(&old).unwrap();
        assert!(
            old_text.contains("info marker one"),
            "the second move kept the newer lines"
        );
        assert!(fs::read_to_string(&path)
            .unwrap()
            .contains("info marker two"));
        let files: Vec<_> = fs::read_dir(&dir).unwrap().collect();
        assert_eq!(files.len(), 2, "termpaper.log and termpaper.log.old only");
        drop(log);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_joined_log_is_never_moved_while_written() {
        let dir = temp_dir("joined");
        let mut log = Log::new();
        let path = log.open_in(&dir, false).unwrap();
        let body = "warn ".to_string() + &"j".repeat(4000);
        for _ in 0..(MAX_LOG_BYTES as usize / 4000 + 10) {
            log.put(&body);
        }
        assert!(!dir.join("termpaper.log.old").exists());
        assert!(fs::metadata(&path).unwrap().len() > MAX_LOG_BYTES);
        drop(log);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn each_level_says_its_name_and_info_lines_only_when_asked() {
        let mut log = Log::new();
        let t = Instant::now();
        assert_eq!(log.lines(t, Level::Warn, "w", false), ["warn w"]);
        assert_eq!(log.lines(t, Level::Error, "e", false), ["error e"]);
        assert!(log.lines(t, Level::Info, "i", false).is_empty());
        assert_eq!(log.lines(t, Level::Info, "i", true), ["info i"]);
    }

    #[test]
    fn termpaper_log_info_asks_for_info_lines() {
        assert!(info_asked(Some("info")));
        assert!(info_asked(Some(" INFO ")));
        for no in [None, Some(""), Some("warn"), Some("1"), Some("debug")] {
            assert!(!info_asked(no), "{no:?}");
        }
        const { assert!(INFO_BY_BUILD, "tests are a dev build: info lines on") };
    }

    #[test]
    fn the_setting_is_read_from_settings_json() {
        assert_eq!(detailed_in_settings(r#"{"detailedLog":true}"#), Some(true));
        assert_eq!(
            detailed_in_settings("\u{feff}{\"fontSize\":14,\"detailedLog\":true}"),
            Some(true)
        );
        assert_eq!(
            detailed_in_settings(r#"{"detailedLog":false}"#),
            Some(false)
        );
        assert_eq!(
            detailed_in_settings(r#"{"detailedLog":"yes"}"#),
            Some(false)
        );
        assert_eq!(detailed_in_settings("{}"), Some(false));
        // Not settings: the setting is left as it was.
        assert_eq!(detailed_in_settings("not json"), None);
        assert_eq!(detailed_in_settings("[true]"), None);
    }

    #[test]
    fn the_start_line_waits_for_the_first_warning_when_info_is_off() {
        let dir = temp_dir("start");
        let mut log = Log::new();
        let path = log.open_in(&dir, true).unwrap();
        log.start = Some("info Termpaper 9 started".into());
        let t = Instant::now();
        let none = log.lines(t, Level::Info, "quiet", false);
        log.put_all(&none);
        assert_eq!(fs::read_to_string(&path).unwrap(), "", "nothing yet");
        let warned = log.lines(t, Level::Warn, "a warning", false);
        log.put_all(&warned);
        let again = log.lines(t, Level::Error, "an error", false);
        log.put_all(&again);
        let text = fs::read_to_string(&path).unwrap();
        let said: Vec<&str> = text
            .lines()
            .map(|l| l.split("] ").nth(1).unwrap())
            .collect();
        assert_eq!(
            said,
            [
                "info Termpaper 9 started",
                "warn a warning",
                "error an error"
            ]
        );
        drop(log);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn past_the_hours_bytes_a_notice_then_a_trickle_then_it_recovers() {
        let mut b = Budget::new(BYTES_PER_HOUR);
        let mut t = Instant::now();
        let big = "w".repeat(2000);
        let mut written = 0u64;
        let mut notice = None;
        'outer: for _ in 0..100_000 {
            t += Duration::from_millis(10);
            for line in b.admit(t, Level::Warn, format!("warn {big}")) {
                if line.starts_with("warn log: ") {
                    notice = Some(line);
                    break 'outer;
                }
                written += cost(&line) as u64;
            }
        }
        assert!(
            written > BYTES_PER_HOUR / 2 && written <= BYTES_PER_HOUR + 4096,
            "{written}"
        );
        assert_eq!(
            notice.as_deref(),
            Some("warn log: over the hour's budget; until it eases, one error each 30 s and one warning each 120 s")
        );
        // The trickle: one error each 30 s, one warning each 120 s (the line that tipped it was the first).
        assert_eq!(b.admit(t, Level::Error, "error e1".into()), ["error e1"]);
        assert!(b.admit(t, Level::Error, "error e2".into()).is_empty());
        assert!(b.admit(t, Level::Warn, "warn w1".into()).is_empty());
        t += TRICKLE_ERRORS;
        assert_eq!(b.admit(t, Level::Error, "error e3".into()), ["error e3"]);
        t += TRICKLE_WARNINGS;
        assert_eq!(b.admit(t, Level::Warn, "warn w2".into()), ["warn w2"]);
        // An hour later: lines again, the first saying how many were dropped.
        t += Duration::from_secs(3600);
        let back = b.admit(t, Level::Warn, "warn w3".into());
        assert_eq!(back.len(), 2, "{back:?}");
        assert_eq!(
            back[0],
            "warn log: the hour's budget allows lines again; 2 line(s) dropped meanwhile"
        );
        assert_eq!(back[1], "warn w3");
    }

    #[test]
    fn info_lines_have_a_budget_of_their_own() {
        let mut log = Log::new();
        let mut t = Instant::now();
        let big = "i".repeat(2000);
        let mut written = 0u64;
        // An info line each 125 ms for two hours.
        for tick in 0..(2 * 3600 * 8) {
            t += Duration::from_millis(125);
            for line in log.lines(t, Level::Info, &format!("{tick} {big}"), true) {
                written += cost(&line) as u64;
            }
        }
        assert!(
            written > INFO_BYTES_PER_HOUR && written < 3 * INFO_BYTES_PER_HOUR,
            "{written}"
        );
        // Warnings and errors are untouched by it.
        assert_eq!(log.lines(t, Level::Warn, "w", true), ["warn w"]);
        assert_eq!(log.lines(t, Level::Error, "e", true), ["error e"]);
        // An hour of quiet later, the next info line says how many were dropped.
        t += Duration::from_secs(3600);
        let back = log.lines(t, Level::Info, "again", true);
        assert!(
            back[0].starts_with("info log: ")
                && back[0].ends_with(" info line(s) dropped (the hour's info budget)"),
            "{back:?}"
        );
        assert_eq!(back.last().unwrap(), "info again");
    }

    #[test]
    fn a_read_from_a_place_past_the_end_reads_on_across_the_move() {
        let dir = temp_dir("read");
        let path = dir.join("termpaper.log");
        fs::write(
            &path, "one
two
",
        )
        .unwrap();
        assert_eq!(
            read_from(&path, 0).unwrap(),
            (
                "one
two
"
                .into(),
                8
            )
        );
        assert_eq!(
            read_from(&path, 4).unwrap(),
            (
                "two
"
                .into(),
                8
            )
        );
        // Moved aside after the read that ended at 8, then a line in the new file.
        fs::write(
            dir.join("termpaper.log.old"),
            "one
two
three
",
        )
        .unwrap();
        fs::write(
            &path, "four
",
        )
        .unwrap();
        assert_eq!(
            read_from(&path, 8).unwrap(),
            (
                "three
four
"
                .into(),
                5
            )
        );
        // A logMark-style read (far past any end) gives where it ends now, and no old lines.
        assert_eq!(read_from(&path, 1_000_000_000_000_000).unwrap().1, 5);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn init_appends_and_log_writes_lines() {
        let dir = temp_dir("init");
        let path = init(&dir).unwrap();
        warn("first line");
        let path_again = init(&dir).unwrap();
        error("second line");
        assert_eq!(path, path_again);
        let text = fs::read_to_string(&path).unwrap();
        let first = text.find("warn first line").expect("first line kept");
        let second = text.find("error second line").expect("second line written");
        assert!(first < second);
        assert!(text
            .lines()
            .all(|l| l.contains(&format!("[{}]", std::process::id()))));
        let mut log = LOG.lock().unwrap_or_else(PoisonError::into_inner);
        log.file = None;
        log.path = None;
        drop(log);
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod poison_tests {
    use super::*;

    /// A thread that panicked while logging does not stop the log.
    #[test]
    fn logging_goes_on_after_a_panic_holding_the_log() {
        let _ = std::thread::spawn(|| {
            let _log = LOG.lock();
            panic!("poisoning the log");
        })
        .join();
        assert!(LOG.is_poisoned());
        warn("after a panic");
    }

    /// Going on after a panic is logged, once for the whole run.
    #[test]
    fn recovering_from_a_panic_is_logged_once() {
        let m = std::sync::Arc::new(Mutex::new(0));
        let m2 = m.clone();
        let _ = std::thread::spawn(move || {
            let _g = m2.lock();
            panic!("poisoning");
        })
        .join();
        for _ in 0..3 {
            let _g = m.lock().unwrap_or_else(recovered);
        }
        warn("after");
        assert_eq!(
            RECOVERY_NOTICES.load(std::sync::atomic::Ordering::SeqCst),
            1
        );
    }
}
