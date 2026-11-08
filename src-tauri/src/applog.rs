//! The app's log file, `termpaper.log` in the app's log folder
//! (`%LOCALAPPDATA%\com.termpaper.app\logs` on Windows): the only place the
//! log goes, on every platform and in every build (never stderr).

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

/// A log larger than this at startup is moved to `termpaper.log.old`.
const MAX_LOG_BYTES: u64 = 1024 * 1024;

static LOG: Mutex<Option<File>> = Mutex::new(None);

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
        log(RECOVERY_NOTICE);
    }
    guard
}

/// Opens `dir/termpaper.log` for appending, after moving it aside if it has
/// grown past `MAX_LOG_BYTES`. Returns the log's path.
pub fn init(dir: &Path) -> std::io::Result<PathBuf> {
    let (path, file) = open(dir, true)?;
    *lock_log() = Some(file);
    Ok(path)
}

/// Opens `dir/termpaper.log` for appending, never moving it aside: for a process
/// writing to the log of an app that runs (the app keeps writing to the file it
/// opened, which a move would take away). Returns the log's path.
pub fn join(dir: &Path) -> std::io::Result<PathBuf> {
    let (path, file) = open(dir, false)?;
    *lock_log() = Some(file);
    Ok(path)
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

/// Writes one line, prefixed with the UTC time and the process id.
pub fn log(message: &str) {
    write_line(&mut lock_log(), message);
}

/// The log's own lock. Not through `recovered`, which would log while
/// holding it: the notice is written here instead.
fn lock_log() -> std::sync::MutexGuard<'static, Option<File>> {
    let mut notice = false;
    let mut file = LOG.lock().unwrap_or_else(|poisoned| {
        notice = first_recovery();
        poisoned.into_inner()
    });
    if notice {
        write_line(&mut file, RECOVERY_NOTICE);
    }
    file
}

/// `message` as a line of the log, to the file (if open).
fn write_line(file: &mut Option<File>, message: &str) {
    let line = format!(
        "{} [{}] {}\n",
        timestamp(SystemTime::now()),
        std::process::id(),
        message
    );
    if let Some(file) = file.as_mut() {
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
    }
    // The dev harness hears each line as it is written (nothing without the dev-harness feature).
    crate::dev_harness::log_line(line.trim_end());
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
        let dir = std::env::temp_dir().join(format!("termpaper-applog-big-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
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
    fn init_appends_and_log_writes_lines() {
        let dir = std::env::temp_dir().join(format!("termpaper-applog-{}", std::process::id()));
        let path = init(&dir).unwrap();
        log("first line");
        let path_again = init(&dir).unwrap();
        log("second line");
        assert_eq!(path, path_again);
        let text = fs::read_to_string(&path).unwrap();
        let first = text.find("first line").expect("first line kept");
        let second = text.find("second line").expect("second line written");
        assert!(first < second);
        assert!(text
            .lines()
            .all(|l| l.contains(&format!("[{}]", std::process::id()))));
        *LOG.lock().unwrap_or_else(PoisonError::into_inner) = None;
        let _ = fs::remove_file(&path);
        let _ = fs::remove_dir(&dir);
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
        log("after a panic");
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
        log("after");
        assert_eq!(
            RECOVERY_NOTICES.load(std::sync::atomic::Ordering::SeqCst),
            1
        );
    }
}
