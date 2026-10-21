//! The app's log file, `termpaper.log` in the app's log folder
//! (`%LOCALAPPDATA%\com.termpaper.app\logs` on Windows). Lines also go to
//! stderr, which a release build on Windows does not have.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

/// A log larger than this at startup is moved to `termpaper.log.old`.
const MAX_LOG_BYTES: u64 = 1024 * 1024;

static LOG: Mutex<Option<File>> = Mutex::new(None);

/// Opens `dir/termpaper.log` for appending, after moving it aside if it has
/// grown past `MAX_LOG_BYTES`. Returns the log's path.
pub fn init(dir: &Path) -> std::io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let path = dir.join("termpaper.log");
    if fs::metadata(&path).map(|m| m.len() > MAX_LOG_BYTES).unwrap_or(false) {
        let _ = fs::rename(&path, dir.join("termpaper.log.old"));
    }
    let file = OpenOptions::new().create(true).append(true).open(&path)?;
    *LOG.lock().unwrap_or_else(PoisonError::into_inner) = Some(file);
    Ok(path)
}

/// Writes one line, prefixed with the UTC time and the process id.
pub fn log(message: &str) {
    let line = format!("{} [{}] {}\n", timestamp(SystemTime::now()), std::process::id(), message);
    eprint!("{line}");
    if let Some(file) = LOG.lock().unwrap_or_else(PoisonError::into_inner).as_mut() {
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
    }
}

/// `YYYY-MM-DD HH:MM:SS.mmmZ` in UTC.
fn timestamp(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = since.as_secs();
    let (year, month, day) = civil_from_days((secs / 86_400) as i64);
    let rem = secs % 86_400;
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem / 60 % 60,
        rem % 60,
        since.subsec_millis()
    )
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian
/// (Howard Hinnant's `civil_from_days`).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    (year, month, day)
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
        assert!(text.lines().all(|l| l.contains(&format!("[{}]", std::process::id()))));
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
}
