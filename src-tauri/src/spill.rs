//! A pane's older scrollback on disk (the scrollback store): the rows that left its buffer, one
//! scrollback record a line (xterm patch 41: JSON with the row's text in `t`), in `spill/<key>.jsonl`
//! in the data folder. The pane appends the rows that trim, reads ranges back when the user scrolls up
//! into them, and searches their text; the file goes when the pane's history is cleared or the pane
//! closes, and stays with a saved session (src/scrollback-store.ts).

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const FOLDER: &str = "spill";

/// A spill file's line starts, read once and kept: a ranged read seeks, not scans.
#[derive(Default, Clone)]
struct Index {
    /// The byte offset of each line's start; the file's length after the last.
    starts: Vec<u64>,
    end: u64,
}

impl Index {
    fn len(&self) -> u64 {
        self.starts.len() as u64
    }
}

fn indexes() -> &'static Mutex<HashMap<PathBuf, Index>> {
    static INDEXES: OnceLock<Mutex<HashMap<PathBuf, Index>>> = OnceLock::new();
    INDEXES.get_or_init(Default::default)
}

/// A key names one pane's file: letters, digits, `-` and `_`, as a pane's id in a window's.
pub fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 128
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn path_of(dir: &Path, key: &str) -> Result<PathBuf, String> {
    if !valid_key(key) {
        return Err(format!("not a scrollback store key: {key:?}"));
    }
    Ok(dir.join(FOLDER).join(format!("{key}.jsonl")))
}

/// The file's index, built by a scan the first time (none: an empty store).
fn index_of(path: &Path) -> std::io::Result<Index> {
    let mut map = indexes().lock().unwrap();
    if let Some(index) = map.get(path) {
        return Ok(index.clone());
    }
    let index = scan(path)?;
    map.insert(path.to_path_buf(), index.clone());
    Ok(index)
}

fn scan(path: &Path) -> std::io::Result<Index> {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Index::default()),
        Err(e) => return Err(e),
    };
    let mut reader = BufReader::new(file);
    let mut index = Index::default();
    let mut at = 0u64;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = reader.read_until(b'\n', &mut line)? as u64;
        if n == 0 {
            break;
        }
        // A last line cut short (a crash mid-append) is left out, and written over by the next append.
        if line.last() != Some(&b'\n') {
            break;
        }
        index.starts.push(at);
        at += n;
    }
    index.end = at;
    Ok(index)
}

fn forget(path: &Path) {
    indexes().lock().unwrap().remove(path);
}

/// Appends records (each one line: no newline inside) and returns the store's row count. With `max`,
/// the oldest rows past it go: the file is rewritten once it holds a quarter more than `max` (at least
/// 1000 rows more), so a long run rewrites it now and then, not on each append.
pub fn append(dir: &Path, key: &str, records: &[String], max: Option<u64>) -> Result<u64, String> {
    let path = path_of(dir, key)?;
    if records.iter().any(|r| r.contains('\n')) {
        return Err("a scrollback record holds a newline".into());
    }
    let run = || -> std::io::Result<u64> {
        let mut index = index_of(&path)?;
        if records.is_empty() {
            return Ok(index.len());
        }
        fs::create_dir_all(path.parent().unwrap())?;
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(&path)?;
        // Over a line cut short by a crash.
        file.set_len(index.end)?;
        file.seek(SeekFrom::Start(index.end))?;
        let mut data = String::new();
        let mut at = index.end;
        for r in records {
            index.starts.push(at);
            at += r.len() as u64 + 1;
            data.push_str(r);
            data.push('\n');
        }
        file.write_all(data.as_bytes())?;
        index.end = at;
        if let Some(max) = max {
            if index.len() > max + (max / 4).max(1000) {
                index = keep_last(&path, &index, max)?;
            }
        }
        let len = index.len();
        indexes().lock().unwrap().insert(path.clone(), index);
        Ok(len)
    };
    run().map_err(|e| e.to_string())
}

/// Rewrites the file with its last `keep` rows (written beside it, then moved over it).
fn keep_last(path: &Path, index: &Index, keep: u64) -> std::io::Result<Index> {
    let drop = index.len().saturating_sub(keep) as usize;
    if drop == 0 {
        return Ok(index.clone());
    }
    let from = index.starts[drop];
    let mut src = File::open(path)?;
    src.seek(SeekFrom::Start(from))?;
    let tmp = path.with_extension("jsonl.tmp");
    {
        let mut dst = File::create(&tmp)?;
        std::io::copy(&mut src.take(index.end - from), &mut dst)?;
        dst.flush()?;
    }
    fs::rename(&tmp, path)?;
    Ok(Index {
        starts: index.starts[drop..].iter().map(|s| s - from).collect(),
        end: index.end - from,
    })
}

/// Rows `start..start + count` (fewer past the end), the oldest first.
pub fn read(dir: &Path, key: &str, start: u64, count: u64) -> Result<Vec<String>, String> {
    let path = path_of(dir, key)?;
    let run = || -> std::io::Result<Vec<String>> {
        let index = index_of(&path)?;
        let len = index.len();
        if start >= len || count == 0 {
            return Ok(Vec::new());
        }
        let last = (start + count).min(len);
        let from = index.starts[start as usize];
        let to = if last == len {
            index.end
        } else {
            index.starts[last as usize]
        };
        let mut file = File::open(&path)?;
        file.seek(SeekFrom::Start(from))?;
        let mut buf = vec![0u8; (to - from) as usize];
        file.read_exact(&mut buf)?;
        Ok(String::from_utf8_lossy(&buf)
            .split_terminator('\n')
            .map(str::to_owned)
            .collect())
    };
    run().map_err(|e| e.to_string())
}

/// The store's row count.
pub fn len(dir: &Path, key: &str) -> Result<u64, String> {
    let path = path_of(dir, key)?;
    index_of(&path).map(|i| i.len()).map_err(|e| e.to_string())
}

/// Removes the pane's file (its history cleared, or the pane closed).
pub fn delete(dir: &Path, key: &str) -> Result<(), String> {
    let path = path_of(dir, key)?;
    forget(&path);
    match fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Removes every file but those of `keep` (the panes a saved session or an open window still has).
pub fn prune(dir: &Path, keep: &[String]) -> Result<u32, String> {
    let folder = dir.join(FOLDER);
    let Ok(entries) = fs::read_dir(&folder) else {
        return Ok(0);
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(key) = name.strip_suffix(".jsonl") else {
            continue;
        };
        if keep.iter().any(|k| k == key) {
            continue;
        }
        forget(&entry.path());
        if fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// The rows whose text (`t`) holds `query`, newest first, at most `limit`, from row `before` down
/// (exclusive; none: from the end). Wrapped rows are searched joined with the rows they continue, and a
/// match is told at the first row of the joined line.
pub fn search(
    dir: &Path,
    key: &str,
    query: &str,
    case_sensitive: bool,
    before: Option<u64>,
    limit: u32,
) -> Result<Vec<u64>, String> {
    let path = path_of(dir, key)?;
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let needle = if case_sensitive {
        query.to_owned()
    } else {
        query.to_lowercase()
    };
    let run = || -> std::io::Result<Vec<u64>> {
        let index = index_of(&path)?;
        let end = before.unwrap_or(index.len()).min(index.len());
        let file = match File::open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e),
        };
        // Joined lines: (first row, text), in order, up to `end`.
        let mut joined: Vec<(u64, String)> = Vec::new();
        let reader = BufReader::new(file);
        for (row, line) in reader.lines().enumerate() {
            let row = row as u64;
            if row >= end {
                break;
            }
            let line = line?;
            let (text, wrapped) = record_text(&line);
            match joined.last_mut() {
                Some((_, prev)) if wrapped => prev.push_str(&text),
                _ => joined.push((row, text)),
            }
        }
        let mut found = Vec::new();
        for (row, text) in joined.iter().rev() {
            let hay = if case_sensitive {
                text.clone()
            } else {
                text.to_lowercase()
            };
            if hay.contains(&needle) {
                found.push(*row);
                if found.len() as u32 >= limit {
                    break;
                }
            }
        }
        Ok(found)
    };
    run().map_err(|e| e.to_string())
}

/// A record's text and whether it continues the row before (a record that cannot be read: blank).
fn record_text(line: &str) -> (String, bool) {
    match serde_json::from_str::<serde_json::Value>(line) {
        Ok(v) => (
            v.get("t").and_then(|t| t.as_str()).unwrap_or("").to_owned(),
            v.get("w").and_then(|w| w.as_u64()).unwrap_or(0) == 1,
        ),
        Err(_) => (String::new(), false),
    }
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

fn dir_of(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::config::data_dir(app).map_err(String::from)
}

#[tauri::command]
pub async fn scrollback_store_append(
    app_handle: tauri::AppHandle,
    key: String,
    records: Vec<String>,
    max: Option<u64>,
) -> Result<u64, String> {
    let dir = dir_of(&app_handle)?;
    blocking(move || append(&dir, &key, &records, max)).await
}

#[tauri::command]
pub async fn scrollback_store_read(
    app_handle: tauri::AppHandle,
    key: String,
    start: u64,
    count: u64,
) -> Result<Vec<String>, String> {
    let dir = dir_of(&app_handle)?;
    blocking(move || read(&dir, &key, start, count)).await
}

#[tauri::command]
pub async fn scrollback_store_len(
    app_handle: tauri::AppHandle,
    key: String,
) -> Result<u64, String> {
    let dir = dir_of(&app_handle)?;
    blocking(move || len(&dir, &key)).await
}

#[tauri::command]
pub async fn scrollback_store_delete(
    app_handle: tauri::AppHandle,
    key: String,
) -> Result<(), String> {
    let dir = dir_of(&app_handle)?;
    blocking(move || delete(&dir, &key)).await
}

#[tauri::command]
pub async fn scrollback_store_prune(
    app_handle: tauri::AppHandle,
    keep: Vec<String>,
) -> Result<u32, String> {
    let dir = dir_of(&app_handle)?;
    blocking(move || prune(&dir, &keep)).await
}

#[tauri::command]
pub async fn scrollback_store_search(
    app_handle: tauri::AppHandle,
    key: String,
    query: String,
    case_sensitive: bool,
    before: Option<u64>,
    limit: u32,
) -> Result<Vec<u64>, String> {
    let dir = dir_of(&app_handle)?;
    blocking(move || search(&dir, &key, &query, case_sensitive, before, limit)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(t: &str, wrapped: bool) -> String {
        serde_json::json!({ "t": t, "w": if wrapped { 1 } else { 0 } }).to_string()
    }

    /// A fresh folder, removed when dropped.
    struct Dir(PathBuf);
    impl Dir {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn dir() -> Dir {
        let d = std::env::temp_dir().join(format!("termpaper-spill-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&d).unwrap();
        Dir(d)
    }

    #[test]
    fn appends_and_reads_ranges() {
        let d = dir();
        let rows: Vec<String> = (0..10).map(|i| rec(&format!("row {i}"), false)).collect();
        assert_eq!(append(d.path(), "p1", &rows[..4], None).unwrap(), 4);
        assert_eq!(append(d.path(), "p1", &rows[4..], None).unwrap(), 10);
        assert_eq!(read(d.path(), "p1", 3, 2).unwrap(), rows[3..5].to_vec());
        assert_eq!(read(d.path(), "p1", 8, 5).unwrap(), rows[8..].to_vec());
        assert!(read(d.path(), "p1", 10, 1).unwrap().is_empty());
        // A fresh index (another run) reads the same.
        forget(&path_of(d.path(), "p1").unwrap());
        assert_eq!(len(d.path(), "p1").unwrap(), 10);
        assert_eq!(read(d.path(), "p1", 0, 1).unwrap(), rows[..1].to_vec());
    }

    #[test]
    fn keeps_the_last_rows_past_max() {
        let d = dir();
        let rows: Vec<String> = (0..3000).map(|i| rec(&format!("r{i}"), false)).collect();
        // Not over max + 1000 yet: kept whole.
        assert_eq!(
            append(d.path(), "p", &rows[..2000], Some(1000)).unwrap(),
            2000
        );
        // Over it: the last 1000 kept.
        assert_eq!(
            append(d.path(), "p", &rows[2000..], Some(1000)).unwrap(),
            1000
        );
        assert_eq!(read(d.path(), "p", 0, 1).unwrap(), vec![rows[2000].clone()]);
        forget(&path_of(d.path(), "p").unwrap());
        assert_eq!(len(d.path(), "p").unwrap(), 1000);
    }

    #[test]
    fn a_line_cut_short_is_dropped_and_written_over() {
        let d = dir();
        let path = path_of(d.path(), "p").unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, format!("{}\n{{\"t\":\"cut", rec("a", false))).unwrap();
        assert_eq!(len(d.path(), "p").unwrap(), 1);
        assert_eq!(append(d.path(), "p", &[rec("b", false)], None).unwrap(), 2);
        assert_eq!(
            read(d.path(), "p", 0, 5).unwrap(),
            vec![rec("a", false), rec("b", false)]
        );
    }

    #[test]
    fn deletes_and_prunes() {
        let d = dir();
        for k in ["a", "b", "c"] {
            append(d.path(), k, &[rec("x", false)], None).unwrap();
        }
        delete(d.path(), "a").unwrap();
        assert_eq!(len(d.path(), "a").unwrap(), 0);
        assert_eq!(prune(d.path(), &["b".into()]).unwrap(), 1);
        assert_eq!(len(d.path(), "b").unwrap(), 1);
        assert_eq!(len(d.path(), "c").unwrap(), 0);
    }

    #[test]
    fn searches_newest_first_with_wrapped_rows_joined() {
        let d = dir();
        let rows = vec![
            rec("alpha one", false),
            rec("needle in", false),
            rec("a hay", false),
            rec("nee", false),
            rec("dle wrapped", true),
            rec("NEEDLE caps", false),
        ];
        append(d.path(), "p", &rows, None).unwrap();
        assert_eq!(
            search(d.path(), "p", "needle", false, None, 10).unwrap(),
            vec![5, 3, 1]
        );
        assert_eq!(
            search(d.path(), "p", "needle", true, None, 10).unwrap(),
            vec![3, 1]
        );
        assert_eq!(
            search(d.path(), "p", "needle", false, Some(3), 10).unwrap(),
            vec![1]
        );
        assert_eq!(
            search(d.path(), "p", "needle", false, None, 1).unwrap(),
            vec![5]
        );
        assert!(search(d.path(), "p", "absent", false, None, 10)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn refuses_keys_that_are_not_names() {
        let d = dir();
        assert!(append(d.path(), "../x", &[rec("x", false)], None).is_err());
        assert!(append(d.path(), "a/b", &[rec("x", false)], None).is_err());
        assert!(append(d.path(), "", &[rec("x", false)], None).is_err());
        assert!(append(d.path(), "p", &["a\nb".into()], None).is_err());
    }
}
