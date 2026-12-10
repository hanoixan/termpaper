//! Which saved session files are a window's: its page tells us its window id
//! (`set_window_session`), so a window the app closes itself, with no working
//! page to save it (a page that keeps crashing), can have its files dropped.
//! Left behind with no closedAt, they would make a later normal quit look
//! like a crash, and the windows closed at that quit would be dropped.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Window id by window label.
#[derive(Default)]
pub struct WindowFiles(Mutex<HashMap<String, String>>);

impl WindowFiles {
    pub fn set(&self, label: &str, window_id: &str) {
        self.0
            .lock()
            .unwrap_or_else(crate::applog::recovered)
            .insert(label.to_string(), window_id.to_string());
    }

    /// Window `label`'s id, forgotten.
    pub fn take(&self, label: &str) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(crate::applog::recovered)
            .remove(label)
    }
}

/// A window's layout and history files under the data folder; None for an id
/// that is not a plain name.
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub fn session_files(data_dir: &Path, window_id: &str) -> Option<[PathBuf; 2]> {
    let plain = !window_id.is_empty()
        && window_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    plain.then(|| {
        let dir = data_dir.join("session");
        [
            dir.join(format!("{window_id}.json")),
            dir.join(format!("{window_id}.scrollback.json")),
        ]
    })
}

/// Deletes a window's saved files; nothing for an odd id or a file not there.
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub fn delete_session_files(data_dir: &Path, window_id: &str) {
    for file in session_files(data_dir, window_id).into_iter().flatten() {
        if let Err(e) = std::fs::remove_file(&file) {
            if e.kind() != std::io::ErrorKind::NotFound {
                crate::applog::warn(&format!("{} not deleted: {e}", file.display()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_id_is_found_by_label_once() {
        let files = WindowFiles::default();
        files.set("termpaper-1", "w1");
        files.set("termpaper-1", "w2");
        assert_eq!(files.take("termpaper-1").as_deref(), Some("w2"));
        assert_eq!(files.take("termpaper-1"), None);
    }

    #[test]
    fn a_window_files_are_deleted_and_no_others() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-window-files-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("session")).unwrap();
        let [layout, scrollback] = session_files(&dir, "w1").unwrap();
        std::fs::write(&layout, "{}").unwrap();
        std::fs::write(&scrollback, "{}").unwrap();
        let other = dir.join("session").join("w2.json");
        std::fs::write(&other, "{}").unwrap();
        delete_session_files(&dir, "w1");
        assert!(!layout.exists());
        assert!(!scrollback.exists());
        assert!(other.exists());
        std::fs::remove_file(&other).unwrap();
        std::fs::remove_dir(dir.join("session")).unwrap();
        std::fs::remove_dir(&dir).unwrap();
    }

    #[test]
    fn odd_window_ids_are_refused() {
        for id in ["", "..", "../x", "a/b", "a\\b", "x.json"] {
            assert!(session_files(Path::new("."), id).is_none(), "{id:?}");
        }
    }
}
