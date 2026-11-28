//! Which backgrounds the installers ship: backgrounds/ship.json names them (pages and images alike), and
//! README.html, the pages' guide, always ships. build.rs stages them into `target/ship-backgrounds/` at the
//! repository's root, which the release builds' resources point at (src-tauri/tauri.ship.conf.json, given by
//! scripts/release/build-*); a development or dev-harness build keeps the whole backgrounds folder
//! (tauri.conf.json). docs/backgrounds.md says so for the pages' authors, INSTALL.md for releases.
//!
//! - A listed file that is not in the folder fails the build, naming it.
//! - A background in the folder that is not listed (a page or an image, by its extension) is left out of the
//!   installers, and the build says so.
//!
//! Compiled into build.rs (`#[path]`) and, for its tests, into the crate.

use std::collections::BTreeSet;
use std::path::Path;

/// The list's file, in the backgrounds folder.
pub const LIST: &str = "ship.json";
/// The guide, which always ships.
pub const GUIDE: &str = "README.html";

/// What a staging did: the files the installers ship, and the backgrounds left out of them.
#[derive(Debug, PartialEq)]
pub struct Staged {
    pub shipped: Vec<String>,
    pub left_out: Vec<String>,
}

/// Whether `name` is a background by its extension: a page, or an image Termpaper takes.
fn background(name: &str) -> bool {
    let ext = name.rsplit_once('.').map_or("", |(_, e)| e);
    ["html", "htm", "png", "jpg", "jpeg", "gif", "webp", "bmp"]
        .iter()
        .any(|e| e.eq_ignore_ascii_case(ext))
}

/// The names ship.json's text (`list`) lists, checked against `present` (the folder's files): the files
/// the installers ship (README.html among them), and the backgrounds left out. Err says what is wrong.
pub fn plan(list: &str, present: &BTreeSet<String>) -> Result<Staged, String> {
    let value: serde_json::Value =
        serde_json::from_str(list).map_err(|e| format!("not JSON: {e}"))?;
    let object = value
        .as_object()
        .ok_or("not a JSON object ({ \"ship\": [...] })")?;
    if let Some(key) = object.keys().find(|k| *k != "ship" && *k != "comment") {
        return Err(format!(
            "unknown key {key:?} (only \"ship\" and \"comment\")"
        ));
    }
    let names = object
        .get("ship")
        .and_then(|v| v.as_array())
        .ok_or("no \"ship\" list")?;
    let mut shipped = BTreeSet::new();
    for name in names {
        let name = name
            .as_str()
            .ok_or_else(|| format!("{name} is not a file's name"))?;
        if name.is_empty()
            || name.starts_with('.')
            || name.contains(['/', '\\', ':'])
            || name == LIST
        {
            return Err(format!(
                "{name:?} is not a background's file name in the folder"
            ));
        }
        if !present.contains(name) {
            return Err(format!(
                "{name} is listed but is not in the backgrounds folder"
            ));
        }
        if !shipped.insert(name.to_string()) {
            return Err(format!("{name} is listed twice"));
        }
    }
    if !present.contains(GUIDE) {
        return Err(format!(
            "{GUIDE} is not in the backgrounds folder (it always ships: node scripts/backgrounds/readme.mjs writes it)"
        ));
    }
    shipped.insert(GUIDE.to_string());
    let left_out = present
        .iter()
        .filter(|n| background(n) && !shipped.contains(*n) && !n.starts_with('.'))
        .cloned()
        .collect();
    Ok(Staged {
        shipped: shipped.into_iter().collect(),
        left_out,
    })
}

/// The folder's files (not its folders), by name.
fn files(dir: &Path) -> Result<BTreeSet<String>, String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(entries
        .filter_map(Result::ok)
        .filter(|e| e.path().is_file())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect())
}

/// Stages `backgrounds`' shipped files into `out`, which then holds exactly those (another file there is
/// removed; one already as it should be is left alone, so a build sees nothing change).
pub fn stage(backgrounds: &Path, out: &Path) -> Result<Staged, String> {
    let list_path = backgrounds.join(LIST);
    let list =
        std::fs::read_to_string(&list_path).map_err(|e| format!("{}: {e}", list_path.display()))?;
    let staged = plan(&list, &files(backgrounds)?)?;
    std::fs::create_dir_all(out).map_err(|e| format!("{}: {e}", out.display()))?;
    for name in files(out)? {
        if !staged.shipped.contains(&name) {
            let gone = out.join(&name);
            std::fs::remove_file(&gone).map_err(|e| format!("{}: {e}", gone.display()))?;
        }
    }
    for name in &staged.shipped {
        let (from, to) = (backgrounds.join(name), out.join(name));
        let bytes = std::fs::read(&from).map_err(|e| format!("{}: {e}", from.display()))?;
        if std::fs::read(&to).ok().as_deref() != Some(bytes.as_slice()) {
            std::fs::write(&to, &bytes).map_err(|e| format!("{}: {e}", to.display()))?;
        }
    }
    Ok(staged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn set(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("termpaper-ship-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_list_ships_its_files_and_the_guide_and_says_what_is_left_out() {
        let present = set(&[
            "a.html",
            "b.htm",
            "sky.png",
            "README.html",
            "ship.json",
            "notes.txt",
            ".x.html",
        ]);
        let staged = plan(
            r#"{ "comment": "what ships", "ship": ["b.htm", "sky.png"] }"#,
            &present,
        )
        .unwrap();
        assert_eq!(staged.shipped, ["README.html", "b.htm", "sky.png"]);
        assert_eq!(staged.left_out, ["a.html"]);
        // The guide listed too is the guide once.
        let staged = plan(r#"{ "ship": ["README.html", "a.html"] }"#, &present).unwrap();
        assert_eq!(staged.shipped, ["README.html", "a.html"]);
    }

    #[test]
    fn a_listed_file_that_is_missing_fails_naming_it() {
        let present = set(&["a.html", "README.html"]);
        let err = plan(r#"{ "ship": ["a.html", "gone.html"] }"#, &present).unwrap_err();
        assert!(
            err.contains("gone.html") && err.contains("not in the backgrounds folder"),
            "{err}"
        );
        assert!(plan(r#"{ "ship": [] }"#, &set(&["a.html"]))
            .unwrap_err()
            .contains("README.html"));
    }

    #[test]
    fn a_list_out_of_shape_fails_saying_why() {
        let present = set(&["a.html", "README.html"]);
        for (list, says) in [
            ("[\"a.html\"]", "not a JSON object"),
            ("{ \"ship\": \"a.html\" }", "no \"ship\" list"),
            ("{ }", "no \"ship\" list"),
            ("{ \"ship\": [], \"shipp\": [] }", "unknown key"),
            ("{ \"ship\": [1] }", "not a file's name"),
            (
                "{ \"ship\": [\"../a.html\"] }",
                "not a background's file name",
            ),
            (
                "{ \"ship\": [\"sub/a.html\"] }",
                "not a background's file name",
            ),
            (
                "{ \"ship\": [\"ship.json\"] }",
                "not a background's file name",
            ),
            ("{ \"ship\": [\"a.html\", \"a.html\"] }", "listed twice"),
            ("{ \"ship\": [", "not JSON"),
        ] {
            let err = plan(list, &present).unwrap_err();
            assert!(err.contains(says), "{list}: {err}");
        }
    }

    #[test]
    fn staging_leaves_exactly_the_shipped_files() {
        let from = scratch("from");
        for (name, text) in [
            ("a.html", "a"),
            ("b.html", "b"),
            ("c.png", "c"),
            ("README.html", "guide"),
            ("ship.json", r#"{ "ship": ["a.html", "c.png"] }"#),
        ] {
            std::fs::write(from.join(name), text).unwrap();
        }
        let out = scratch("out");
        std::fs::write(out.join("old.html"), "from an earlier list").unwrap();
        let staged = stage(&from, &out).unwrap();
        assert_eq!(staged.left_out, ["b.html"]);
        assert_eq!(
            files(&out).unwrap(),
            set(&["README.html", "a.html", "c.png"])
        );
        assert_eq!(std::fs::read_to_string(out.join("a.html")).unwrap(), "a");
        // A file changed since is staged again; a missing one fails, and the folder is left as it was.
        std::fs::write(from.join("a.html"), "a2").unwrap();
        stage(&from, &out).unwrap();
        assert_eq!(std::fs::read_to_string(out.join("a.html")).unwrap(), "a2");
        std::fs::remove_file(from.join("c.png")).unwrap();
        assert!(stage(&from, &out).unwrap_err().contains("c.png"));
        assert_eq!(
            files(&out).unwrap(),
            set(&["README.html", "a.html", "c.png"])
        );
        let _ = std::fs::remove_dir_all(from);
        let _ = std::fs::remove_dir_all(out);
    }

    #[test]
    fn the_repositorys_list_stages_exactly_its_files_and_the_guide() {
        let backgrounds = Path::new(env!("CARGO_MANIFEST_DIR")).join("../backgrounds");
        let list: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(backgrounds.join(LIST)).unwrap())
                .unwrap();
        let mut want: BTreeSet<String> = list["ship"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_str().unwrap().to_string())
            .collect();
        want.insert(GUIDE.into());
        let out = scratch("repository");
        stage(&backgrounds, &out).unwrap();
        assert_eq!(files(&out).unwrap(), want);
        let _ = std::fs::remove_dir_all(out);
    }
}
