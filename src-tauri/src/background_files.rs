//! Settings' and Pane Settings' arrows over the background's file (src/background-files.ts): the next or
//! the previous file of its kind in the current file's own folder, alphabetically, looping past either end.
//!
//! - Its kind: an image (the types the image dialog offers, `file_dialog::IMAGES`) or a webpage (`.html`,
//!   `.htm`, `file_dialog::PAGES`), by extension, in any case; a page folder's guide, `README.html` or
//!   `README.htm` in any case, is passed over (Browse... still offers it).
//! - The folder alone, not the folders under it, read again at each press, so a file added since is there.
//!   Hidden files (a dot's, Windows' hidden or system ones, the Mac's hidden flag) are left out.
//! - The order: case-insensitive, a run of digits by its number (2 before 10), ties broken by the exact
//!   name, so it is the same on every platform (`natural`).
//! - A current file gone since: the next is the first that sorts after where it would be, the previous the
//!   last before it.
//! - Only a local file has a folder: a path, a `~/` one or a `file:` URL, as the address field takes it
//!   (`background_page::locate`); an `http(s)` address has none.
//!
//! The answer is what the field takes: an image's plain path (as its dialog gives one, which the image is
//! read from), a webpage's `file:` URL without the old file's query (a page's saved settings are its
//! address's, and a new page reads its own defaults).

use std::cmp::Ordering;
use std::path::Path;

use crate::background_page::{file_url, locate, Location};

/// What the background shows, as Settings' Background type names it.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Image,
    Page,
}

impl Kind {
    fn of(mode: &str) -> Result<Self, String> {
        match mode {
            "image" => Ok(Self::Image),
            "webpage" => Ok(Self::Page),
            _ => Err(format!("no files for a background of type {mode:?}")),
        }
    }

    fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Image => crate::file_dialog::IMAGES.extensions,
            Self::Page => crate::file_dialog::PAGES.extensions,
        }
    }

    /// Whether `name` is a file of this kind, by its extension. A page folder's guide (`README.html`, as
    /// the installed backgrounds folder has) is no background: the arrows pass over it.
    fn takes(self, name: &str) -> bool {
        let Some((stem, ext)) = name.rsplit_once('.') else {
            return false;
        };
        !stem.is_empty()
            && (self != Self::Page || !stem.eq_ignore_ascii_case("readme"))
            && self
                .extensions()
                .iter()
                .any(|e| e.eq_ignore_ascii_case(ext))
    }
}

/// `a` against `b`: case-insensitive, a run of digits by its number, then by the exact name.
fn natural(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let run = |it: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut digits = String::new();
                    while let Some(c) = it.next_if(char::is_ascii_digit) {
                        digits.push(c);
                    }
                    digits
                };
                let (m, n) = (run(&mut x), run(&mut y));
                let (m, n) = (m.trim_start_matches('0'), n.trim_start_matches('0'));
                let by_number = m.len().cmp(&n.len()).then_with(|| m.cmp(n));
                if by_number != Ordering::Equal {
                    return by_number;
                }
            }
            (Some(c), Some(d)) => {
                let by_letter = c.to_lowercase().cmp(d.to_lowercase());
                if by_letter != Ordering::Equal {
                    return by_letter;
                }
                x.next();
                y.next();
            }
        }
    }
}

/// Whether the folder's entry `name` is a hidden or system file: a dot's, or by the system's own mark.
fn hidden(name: &str, meta: &std::fs::Metadata) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        const SYSTEM: u32 = 0x4;
        if meta.file_attributes() & (HIDDEN | SYSTEM) != 0 {
            return true;
        }
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const UF_HIDDEN: u32 = 0x8000;
        if meta.st_flags() & UF_HIDDEN != 0 {
            return true;
        }
    }
    let _ = meta;
    false
}

/// The files of `kind` in `dir` (not its folders' files), hidden ones left out, in order (`natural`).
fn listing(dir: &Path, kind: Kind) -> Result<Vec<String>, String> {
    let entries =
        std::fs::read_dir(dir).map_err(|e| format!("could not read {}: {e}", dir.display()))?;
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let own = entry.metadata().ok()?;
            // A link to a file counts as the file; one to a folder, or to nothing, does not.
            let is_file = std::fs::metadata(entry.path()).ok()?.is_file();
            (is_file && kind.takes(&name) && !hidden(&name, &own)).then_some(name)
        })
        .collect();
    names.sort_by(|a, b| natural(a, b));
    Ok(names)
}

/// The name after `current` in `names` (in order), or before it, looping past either end; `current` need
/// not be one of them (a file gone since). None for no names.
fn step<'a>(names: &'a [String], current: &str, forward: bool) -> Option<&'a String> {
    if forward {
        names
            .iter()
            .find(|n| natural(n, current) == Ordering::Greater)
            .or_else(|| names.first())
    } else {
        names
            .iter()
            .rev()
            .find(|n| natural(n, current) == Ordering::Less)
            .or_else(|| names.last())
    }
}

/// The address of the file after (`forward`) or before `current`'s in its folder, for a background of
/// type `mode`; None when the folder has no file of that kind. `home` is for a `~/` path.
fn next_file(
    current: &str,
    mode: &str,
    forward: bool,
    home: Option<&Path>,
) -> Result<Option<String>, String> {
    let kind = Kind::of(mode)?;
    let path = match locate(current, home)? {
        Location::Local { path, .. } => path,
        Location::Remote(_) => return Err("an http(s) address has no folder of files".into()),
    };
    let (Some(dir), Some(name)) = (
        path.parent().filter(|d| !d.as_os_str().is_empty()),
        path.file_name().and_then(|n| n.to_str()),
    ) else {
        return Err(format!("no folder: {}", path.display()));
    };
    let names = listing(dir, kind)?;
    let Some(next) = step(&names, name, forward) else {
        return Ok(None);
    };
    let next = dir.join(next);
    Ok(Some(match kind {
        Kind::Image => next.to_string_lossy().into_owned(),
        Kind::Page => file_url(&next)?,
    }))
}

/// The arrows' press: the address of the next (`forward`) or the previous file of the background's kind
/// (`mode`: "image" or "webpage") in `current`'s folder, or None when it has none.
#[tauri::command]
pub async fn background_next_file(
    window: tauri::WebviewWindow,
    current: String,
    mode: String,
    forward: bool,
) -> Result<Option<String>, String> {
    use tauri::Manager;
    let home = window.path().home_dir().ok();
    next_file(&current, &mode, forward, home.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A new empty folder of the test's own, with `files` in it.
    fn folder(test: &str, files: &[&str]) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("termpaper-bg-files-{test}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for f in files {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        dir
    }

    /// The name of the file `next_file` gives from `current` in `dir`.
    fn walk(dir: &Path, current: &str, mode: &str, forward: bool) -> Option<String> {
        let current = dir.join(current).to_string_lossy().into_owned();
        let next = next_file(&current, mode, forward, None).unwrap()?;
        let path = if mode == "webpage" {
            tauri::Url::parse(&next).unwrap().to_file_path().unwrap()
        } else {
            PathBuf::from(next)
        };
        assert_eq!(path.parent(), Some(dir), "the same folder");
        Some(path.file_name()?.to_str()?.to_string())
    }

    #[test]
    fn names_sort_case_insensitively_by_number_then_by_the_exact_name() {
        let mut names: Vec<&str> = vec![
            "img10.png",
            "Img2.png",
            "img1.png",
            "b.png",
            "A.png",
            "a.png",
            "img02.png",
            "img 3.png",
        ];
        names.sort_by(|a, b| natural(a, b));
        assert_eq!(
            names,
            [
                "A.png",
                "a.png",
                "b.png",
                "img 3.png",
                "img1.png",
                "Img2.png",
                "img02.png",
                "img10.png"
            ]
        );
        assert_eq!(natural("x", "x"), Ordering::Equal);
    }

    #[test]
    fn next_and_previous_walk_the_folder_in_order_and_loop() {
        let dir = folder("walk", &["pic 10.png", "Pic 2.jpg", "pic 1.webp"]);
        assert_eq!(
            walk(&dir, "pic 1.webp", "image", true).unwrap(),
            "Pic 2.jpg"
        );
        assert_eq!(
            walk(&dir, "Pic 2.jpg", "image", true).unwrap(),
            "pic 10.png"
        );
        assert_eq!(
            walk(&dir, "pic 10.png", "image", true).unwrap(),
            "pic 1.webp"
        );
        assert_eq!(
            walk(&dir, "pic 1.webp", "image", false).unwrap(),
            "pic 10.png"
        );
        assert_eq!(
            walk(&dir, "pic 10.png", "image", false).unwrap(),
            "Pic 2.jpg"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn only_the_files_of_the_backgrounds_kind_count() {
        let dir = folder(
            "kind",
            &[
                "a.html", "b.PNG", "c.htm", "d.txt", "e.css", "f.gif", "png", ".html",
            ],
        );
        std::fs::create_dir_all(dir.join("sub.html")).unwrap();
        std::fs::write(dir.join("sub.html").join("inner.html"), b"x").unwrap();
        assert_eq!(listing(&dir, Kind::Page).unwrap(), ["a.html", "c.htm"]);
        assert_eq!(listing(&dir, Kind::Image).unwrap(), ["b.PNG", "f.gif"]);
        assert_eq!(walk(&dir, "a.html", "webpage", true).unwrap(), "c.htm");
        assert_eq!(walk(&dir, "c.htm", "webpage", true).unwrap(), "a.html");
        assert_eq!(walk(&dir, "b.PNG", "image", false).unwrap(), "f.gif");
        assert!(next_file(&dir.join("a.html").to_string_lossy(), "none", true, None).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_page_folders_readme_is_passed_over_in_any_case() {
        let dir = folder(
            "readme",
            &[
                "a.html",
                "README.html",
                "b.htm",
                "readme.HTM",
                "ReadMe.png",
                "readme-too.html",
            ],
        );
        assert_eq!(
            listing(&dir, Kind::Page).unwrap(),
            ["a.html", "b.htm", "readme-too.html"]
        );
        // An image named so is still an image.
        assert_eq!(listing(&dir, Kind::Image).unwrap(), ["ReadMe.png"]);
        assert_eq!(
            walk(&dir, "b.htm", "webpage", true).unwrap(),
            "readme-too.html"
        );
        assert_eq!(
            walk(&dir, "readme-too.html", "webpage", true).unwrap(),
            "a.html"
        );
        // From the README itself (picked with Browse...), the walk goes on from where it sorts: after
        // readme-too.html ('-' before '.'), so past the last.
        assert_eq!(
            walk(&dir, "README.html", "webpage", true).unwrap(),
            "a.html"
        );
        assert_eq!(
            walk(&dir, "README.html", "webpage", false).unwrap(),
            "readme-too.html"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn hidden_and_system_files_are_left_out() {
        let dir = folder("hidden", &["a.png", ".b.png", "c.png", "d.png"]);
        #[cfg(windows)]
        {
            use windows::core::HSTRING;
            use windows::Win32::Storage::FileSystem::{
                SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM,
            };
            unsafe {
                SetFileAttributesW(
                    &HSTRING::from(dir.join("c.png").as_os_str()),
                    FILE_ATTRIBUTE_HIDDEN,
                )
                .unwrap();
                SetFileAttributesW(
                    &HSTRING::from(dir.join("d.png").as_os_str()),
                    FILE_ATTRIBUTE_SYSTEM,
                )
                .unwrap();
            }
            assert_eq!(listing(&dir, Kind::Image).unwrap(), ["a.png"]);
        }
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::ffi::OsStrExt;
            let c = std::ffi::CString::new(dir.join("c.png").as_os_str().as_bytes()).unwrap();
            assert_eq!(
                unsafe { libc::chflags(c.as_ptr(), libc::UF_HIDDEN as _) },
                0
            );
            assert_eq!(listing(&dir, Kind::Image).unwrap(), ["a.png", "d.png"]);
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        assert_eq!(
            listing(&dir, Kind::Image).unwrap(),
            ["a.png", "c.png", "d.png"]
        );
        assert_eq!(
            walk(&dir, "a.png", "image", false).unwrap(),
            listing(&dir, Kind::Image).unwrap().last().unwrap().as_str()
        );
        #[cfg(windows)]
        unsafe {
            use windows::core::HSTRING;
            use windows::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_NORMAL};
            for f in ["c.png", "d.png"] {
                let _ = SetFileAttributesW(
                    &HSTRING::from(dir.join(f).as_os_str()),
                    FILE_ATTRIBUTE_NORMAL,
                );
            }
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn from_a_file_gone_the_walk_starts_where_it_would_sort() {
        let dir = folder("gone", &["a 1.png", "a 3.png", "a 10.png"]);
        assert_eq!(walk(&dir, "a 2.png", "image", true).unwrap(), "a 3.png");
        assert_eq!(walk(&dir, "a 2.png", "image", false).unwrap(), "a 1.png");
        assert_eq!(walk(&dir, "a 11.png", "image", true).unwrap(), "a 1.png");
        assert_eq!(walk(&dir, "a 0.png", "image", false).unwrap(), "a 10.png");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn one_file_gives_itself_and_an_empty_folder_nothing() {
        let dir = folder("one", &["only.htm", "notes.txt"]);
        assert_eq!(walk(&dir, "only.htm", "webpage", true).unwrap(), "only.htm");
        assert_eq!(
            walk(&dir, "only.htm", "webpage", false).unwrap(),
            "only.htm"
        );
        assert_eq!(walk(&dir, "gone.png", "image", true), None);
        let empty = folder("empty", &[]);
        assert_eq!(walk(&empty, "gone.html", "webpage", false), None);
        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(empty);
    }

    #[test]
    fn a_page_s_next_is_its_file_url_without_the_old_query_and_an_image_s_its_path() {
        let dir = folder("address", &["a b.html", "c.html", "d.png", "e.png"]);
        let url = file_url(&dir.join("a b.html")).unwrap();
        let next = next_file(&format!("{url}?lat=51.5&deg=180"), "webpage", true, None)
            .unwrap()
            .unwrap();
        assert_eq!(next, file_url(&dir.join("c.html")).unwrap());
        assert!(!next.contains('?'), "{next}");
        // A page's file: URL in, its file: URL out; an image's path, as a path or a file: URL, its path.
        let back = next_file(&next, "webpage", false, None).unwrap().unwrap();
        assert!(
            back.starts_with("file:///") && back.ends_with("/a%20b.html"),
            "{back}"
        );
        let image = next_file(&file_url(&dir.join("d.png")).unwrap(), "image", true, None)
            .unwrap()
            .unwrap();
        assert_eq!(PathBuf::from(&image), dir.join("e.png"));
        let quoted = format!("\"{}\"", dir.join("e.png").display());
        assert_eq!(
            PathBuf::from(next_file(&quoted, "image", true, None).unwrap().unwrap()),
            dir.join("d.png")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_page_in_home_is_found_by_its_tilde_path() {
        let home = folder("home", &["x.html", "y.html"]);
        let next = next_file("~/x.html", "webpage", true, Some(&home))
            .unwrap()
            .unwrap();
        assert_eq!(next, file_url(&home.join("y.html")).unwrap());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn an_http_address_or_one_with_no_folder_has_no_next_file() {
        for address in [
            "https://example.com/a/b.html",
            "http://example.com/",
            "HTTPS://example.com/x.png",
            "b.html",
            "",
            "ftp://example.com/a.html",
        ] {
            assert!(
                next_file(address, "webpage", true, None).is_err(),
                "{address:?}"
            );
        }
        assert!(next_file("https://example.com/a.png", "image", false, None)
            .unwrap_err()
            .contains("http(s)"));
        let missing = folder("missing", &[]).join("not here");
        assert!(next_file(
            &missing.join("a.png").to_string_lossy(),
            "image",
            true,
            None
        )
        .is_err());
    }
}
