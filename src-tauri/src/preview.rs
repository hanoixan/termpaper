//! A short text file's start, for a hint's preview over a pane (experimental `hints`, src/hints/): an
//! absolute path to a regular file, read up to `MAX_PREVIEW_BYTES`; a file that holds a NUL byte in what is
//! read is not text and is refused.

use std::io::Read;
use std::path::Path;

/// How much of a file a preview reads.
pub const MAX_PREVIEW_BYTES: usize = 64 * 1024;

/// The text at the start of `path`, and whether there was more; an error for what is not a text file.
pub fn read_text(path: &Path) -> Result<(String, bool), String> {
    if !path.is_absolute() {
        return Err("not an absolute path".into());
    }
    let meta = std::fs::metadata(path).map_err(|_| "it is not there".to_string())?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    let mut buf = Vec::with_capacity(MAX_PREVIEW_BYTES.min(meta.len() as usize));
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_PREVIEW_BYTES as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    let more = buf.len() > MAX_PREVIEW_BYTES;
    buf.truncate(MAX_PREVIEW_BYTES);
    if buf.contains(&0) {
        return Err("not a text file".into());
    }
    Ok((String::from_utf8_lossy(&buf).into_owned(), more))
}

/// A text file's start for a hint's preview: `{ text, more }`; refused while hints are off.
#[tauri::command]
pub fn read_preview_text(path: String) -> Result<serde_json::Value, String> {
    if !crate::experimental::enabled("hints") {
        return Err("hints are an experimental feature that is off".into());
    }
    let (text, more) = read_text(Path::new(&path))?;
    Ok(serde_json::json!({ "text": text, "more": more }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preview_reads_the_start_of_a_text_file_and_refuses_the_rest() {
        let dir = std::env::temp_dir().join(format!("termpaper-preview-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.md"), "# Hi\nthere").unwrap();
        assert_eq!(
            read_text(&dir.join("a.md")).unwrap(),
            ("# Hi\nthere".to_string(), false)
        );
        std::fs::write(dir.join("big.txt"), "x".repeat(MAX_PREVIEW_BYTES + 10)).unwrap();
        let (text, more) = read_text(&dir.join("big.txt")).unwrap();
        assert_eq!(text.len(), MAX_PREVIEW_BYTES);
        assert!(more);
        std::fs::write(dir.join("bin"), [1u8, 0, 2]).unwrap();
        assert!(read_text(&dir.join("bin")).is_err());
        assert!(read_text(Path::new("relative.txt")).is_err());
        assert!(read_text(&dir).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
