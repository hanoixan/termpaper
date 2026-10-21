//! Closing windows. Closing a window that is not the last ends its shells and
//! drops its saved layout; the last one keeps its layout for the next start.
//! Windows closed together (taskbar "Close all windows", shutting down) all
//! keep theirs: a window that is not the last drops its layout only after
//! `DISCARD_DELAY`, by which time the app has quit if the rest closed too.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// How long a window that is not the last keeps its saved layout after closing.
pub const DISCARD_DELAY: Duration = Duration::from_secs(3);

/// The windows asked to close.
#[derive(Default)]
pub struct ClosingWindows(Mutex<HashSet<String>>);

impl ClosingWindows {
    /// Window `label` is closing; true if it is the last, every other window in
    /// `open` closing too.
    pub fn closing(&self, label: &str, open: impl IntoIterator<Item = String>) -> bool {
        let mut closing = self.0.lock().unwrap();
        closing.insert(label.to_string());
        open.into_iter().all(|other| closing.contains(&other))
    }

    /// Window `label` is gone.
    pub fn forget(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
}

/// The files a window's layout is saved in, under the data folder; None for
/// an id that is not a plain name.
pub fn session_files(data_dir: &Path, window_id: &str) -> Option<[PathBuf; 2]> {
    let plain = !window_id.is_empty()
        && window_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    plain.then(|| {
        let dir = data_dir.join("session");
        [dir.join(format!("{window_id}.json")), dir.join(format!("{window_id}.scrollback.json"))]
    })
}

/// Deletes a window's saved layout after `delay`, on its own thread; nothing
/// if the app quits first.
pub fn discard_later(data_dir: PathBuf, window_id: String, delay: Duration) -> Result<std::thread::JoinHandle<()>, String> {
    let files = session_files(&data_dir, &window_id).ok_or_else(|| format!("Invalid window id: {window_id}"))?;
    Ok(std::thread::spawn(move || {
        std::thread::sleep(delay);
        for file in files {
            let _ = std::fs::remove_file(file);
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn only_the_last_window_to_close_is_the_last() {
        let closing = ClosingWindows::default();
        assert!(!closing.closing("a", labels(&["a", "b", "c"])));
        assert!(!closing.closing("b", labels(&["a", "b", "c"])));
        assert!(closing.closing("c", labels(&["a", "b", "c"])));
    }

    #[test]
    fn a_window_alone_is_the_last() {
        assert!(ClosingWindows::default().closing("main", labels(&["main"])));
    }

    #[test]
    fn a_window_gone_no_longer_counts() {
        let closing = ClosingWindows::default();
        assert!(!closing.closing("a", labels(&["a", "b"])));
        closing.forget("a");
        // A window opened later, with a new label, is not closing.
        assert!(!closing.closing("b", labels(&["b", "d"])));
    }

    #[test]
    fn a_window_layout_is_discarded_after_the_delay() {
        let dir = std::env::temp_dir().join(format!("termpaper-discard-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("session")).unwrap();
        let [layout, scrollback] = session_files(&dir, "w1").unwrap();
        std::fs::write(&layout, "{}").unwrap();
        std::fs::write(&scrollback, "{}").unwrap();
        let keep = dir.join("session").join("w2.json");
        std::fs::write(&keep, "{}").unwrap();

        let done = discard_later(dir.clone(), "w1".into(), Duration::from_millis(200)).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        assert!(layout.exists(), "discarded before the delay");
        done.join().unwrap();
        assert!(!layout.exists());
        assert!(!scrollback.exists());
        assert!(keep.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn odd_window_ids_are_refused() {
        let dir = std::env::temp_dir();
        for id in ["", "..", "../x", "a/b", "a\\b", "x.json"] {
            assert!(session_files(&dir, id).is_none(), "{id:?}");
            assert!(discard_later(dir.clone(), id.into(), Duration::ZERO).is_err());
        }
    }
}
