//! The background image: read as a `data:` URL for the settings' `backgroundImagePath`.
//!
//! The path comes from the webview (picked in the file dialog, then kept in `settings.json`, which the
//! user may also edit by hand), so this reads only image files: an image extension, and content that
//! starts as that image format does. Anything else is refused before its bytes reach the webview.

use base64::Engine;
use std::fs;
use std::io::Read;
use std::path::Path;

/// The image formats the file dialog offers, by extension: their MIME type and whether `head`
/// (the file's first bytes) starts as that format does.
fn format_of(ext: &str) -> Option<(&'static str, fn(&[u8]) -> bool)> {
    Some(match ext {
        "png" => ("image/png", |h| h.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        "jpg" | "jpeg" => ("image/jpeg", |h| h.starts_with(&[0xff, 0xd8, 0xff])),
        "gif" => ("image/gif", |h| h.starts_with(b"GIF87a") || h.starts_with(b"GIF89a")),
        "webp" => ("image/webp", |h| h.len() >= 12 && h.starts_with(b"RIFF") && &h[8..12] == b"WEBP"),
        "bmp" => ("image/bmp", |h| h.starts_with(b"BM")),
        _ => return None,
    })
}

/// The image at `path` as a `data:` URL. Refused, without reading the file, unless its extension is
/// one of the dialog's image formats; then refused unless it is a regular file whose content starts
/// as that format does.
pub fn data_url(path: &Path) -> Result<String, String> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let (mime, matches) = format_of(&ext).ok_or_else(|| format!("Not an image file: {}", path.display()))?;
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err(format!("Not a file: {}", path.display()));
    }
    let mut data = Vec::new();
    file.read_to_end(&mut data).map_err(|e| e.to_string())?;
    if !matches(&data[..data.len().min(16)]) {
        return Err(format!("Not a {mime} file: {}", path.display()));
    }
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&data)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

    fn temp(name: &str, bytes: &[u8]) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("termpaper-image-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        (dir, path)
    }

    #[test]
    fn reads_each_image_format_with_its_mime_type() {
        let cases: [(&str, &[u8], &str); 6] = [
            ("a.png", PNG, "image/png"),
            ("a.JPG", b"\xff\xd8\xff\xe0\0\x10JFIF", "image/jpeg"),
            ("a.jpeg", b"\xff\xd8\xff\xdb\0\x43", "image/jpeg"),
            ("a.gif", b"GIF89a\x01\0\x01\0", "image/gif"),
            ("a.webp", b"RIFF\x24\0\0\0WEBPVP8 ", "image/webp"),
            ("a.bmp", b"BM\x36\0\0\0\0\0\0\0", "image/bmp"),
        ];
        for (name, bytes, mime) in cases {
            let (dir, path) = temp(name, bytes);
            let url = data_url(&path).unwrap();
            assert!(url.starts_with(&format!("data:{mime};base64,")), "{name}: {url}");
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn refuses_a_file_without_an_image_extension_even_if_it_is_an_image() {
        for name in ["settings.json", "id_rsa", "a.png.txt", "a.svg"] {
            let (dir, path) = temp(name, PNG);
            assert!(data_url(&path).is_err(), "{name} should be refused");
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn refuses_an_image_extension_on_other_content() {
        for (name, bytes) in [("a.png", &b"{\"secret\": 1}"[..]), ("a.jpg", PNG), ("a.gif", b""), ("a.webp", b"RIFF\0\0\0\0WAVE")] {
            let (dir, path) = temp(name, bytes);
            assert!(data_url(&path).is_err(), "{name} with {bytes:?} should be refused");
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn refuses_a_folder_or_a_missing_file() {
        let (dir, _) = temp("x.png", PNG);
        let folder = dir.join("sub.png");
        fs::create_dir_all(&folder).unwrap();
        assert!(data_url(&folder).is_err());
        assert!(data_url(&dir.join("missing.png")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
