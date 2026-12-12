//! The license files Termpaper ships, read for Settings' About Termpaper section
//! (src/settings-sections/about.ts). They are resources in `licenses/` (tauri.conf.json: LICENSES/'s two
//! and THIRD_PARTY_NOTICES.md; tauri.ship.conf.json: THIRD_PARTY_LICENSES.md, which a release build makes
//! with scripts/release/notices.py, and so only a release build has).

use std::path::Path;

/// The files, by the names the page asks for: no other name is read.
const FILES: [&str; 4] = [
    "MIT.txt",
    "Apache-2.0.txt",
    "THIRD_PARTY_NOTICES.md",
    "THIRD_PARTY_LICENSES.md",
];

/// File `name` of `dir`, if it is one of FILES and is there.
fn read_in(dir: &Path, name: &str) -> Option<String> {
    if !FILES.contains(&name) {
        return None;
    }
    std::fs::read_to_string(dir.join(name)).ok()
}

/// A shipped license file's text, or None when this build has none by that name.
#[tauri::command]
pub fn license_text(app: tauri::AppHandle, name: String) -> Option<String> {
    use tauri::Manager;
    let dir = app.path().resource_dir().ok()?.join("licenses");
    read_in(&dir, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_license_files() {
        let dir = std::env::temp_dir().join(format!("termpaper-licenses-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("MIT.txt"), "MIT License").unwrap();
        std::fs::write(dir.join("other.txt"), "not a license").unwrap();
        assert_eq!(read_in(&dir, "MIT.txt").as_deref(), Some("MIT License"));
        assert_eq!(read_in(&dir, "other.txt"), None);
        assert_eq!(read_in(&dir, "../MIT.txt"), None);
        // Listed but not in this build (a development build has no THIRD_PARTY_LICENSES.md).
        assert_eq!(read_in(&dir, "THIRD_PARTY_LICENSES.md"), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_bundle_ships_each_file() {
        // Each name is a resource of the bundle: tauri.conf.json's, or tauri.ship.conf.json's generated one.
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let base = std::fs::read_to_string(root.join("tauri.conf.json")).unwrap();
        let ship = std::fs::read_to_string(root.join("tauri.ship.conf.json")).unwrap();
        for name in FILES {
            let target = format!("\"licenses/{name}\"");
            assert!(
                base.contains(&target) || ship.contains(&target),
                "{name} is not a resource"
            );
        }
    }
}
