//! Linux: Termpaper as the default terminal for xdg-terminal-exec (the launchers that start a desktop
//! entry with `Terminal=true` through it): Termpaper's desktop entry first in the user's
//! `xdg-terminals.list`. A desktop's own list (`<desktop>-xdg-terminals.list`, for each of
//! `XDG_CURRENT_DESKTOP`) is read before the shared one, so the first of those that exists is the one
//! changed; with none, the shared one is made. Off takes Termpaper's entry out of every list, and removes a
//! list left empty. GNOME's and KDE's own "open in terminal" settings and Debian's `x-terminal-emulator`
//! are the desktops' and the system's, not changed here.

use std::path::{Path, PathBuf};

/// Termpaper's desktop entry's id: the Flatpak's is its app id's, the packages' and a build run in place
/// `termpaper.desktop`.
pub fn entry_id(flatpak_id: Option<&str>) -> String {
    match flatpak_id.filter(|id| !id.is_empty()) {
        Some(id) => format!("{id}.desktop"),
        None => "termpaper.desktop".to_string(),
    }
}

/// The lists xdg-terminal-exec reads, in its order: each desktop's own, then the shared one.
pub fn lists(config_home: &Path, current_desktop: Option<&str>) -> Vec<PathBuf> {
    let mut lists: Vec<PathBuf> = current_desktop
        .unwrap_or_default()
        .split(':')
        .map(|d| d.trim().to_ascii_lowercase())
        .filter(|d| !d.is_empty())
        .map(|d| config_home.join(format!("{d}-xdg-terminals.list")))
        .collect();
    lists.push(config_home.join("xdg-terminals.list"));
    lists.dedup();
    lists
}

/// An entry line's desktop entry id: the line without a leading `+`, any `:action`, or white space; None
/// for a comment, a blank line, or an exclusion (`-id`).
fn line_id(line: &str) -> Option<&str> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') || line.starts_with('-') {
        return None;
    }
    let line = line.strip_prefix('+').unwrap_or(line);
    Some(line.split(':').next().unwrap_or(line).trim())
}

/// Whether `text`'s first entry is `id`.
pub fn first_is(text: &str, id: &str) -> bool {
    text.lines().find_map(line_id) == Some(id)
}

/// `text` with `id` first: its other lines for it (and exclusions of it) taken out, the rest kept.
pub fn put_first(text: &str, id: &str) -> String {
    let mut out = format!("{id}\n");
    out.push_str(&take_out(text, id));
    out
}

/// `text` without `id`'s lines.
pub fn take_out(text: &str, id: &str) -> String {
    let mut out = String::new();
    for line in text.lines() {
        let trimmed = line.trim();
        let excluded = trimmed.strip_prefix('-').map(str::trim) == Some(id);
        if line_id(line) == Some(id) || excluded {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

#[cfg(target_os = "linux")]
mod io {
    use super::*;

    /// The user's config folder, the host's in the Flatpak (whose own is in its sandbox's folder).
    fn config_home() -> Option<PathBuf> {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        let xdg = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute());
        Some(match xdg {
            Some(p) if !crate::flatpak::sandboxed() => p,
            _ => home.join(".config"),
        })
    }

    pub fn id() -> String {
        entry_id(std::env::var("FLATPAK_ID").ok().as_deref())
    }

    fn all() -> Vec<PathBuf> {
        let Some(home) = config_home() else {
            return Vec::new();
        };
        lists(&home, std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref())
    }

    /// The list xdg-terminal-exec reads: the first that exists.
    fn read_now() -> Option<(PathBuf, String)> {
        all()
            .into_iter()
            .find_map(|p| std::fs::read_to_string(&p).ok().map(|t| (p, t)))
    }

    pub fn is_on() -> bool {
        read_now().is_some_and(|(_, text)| first_is(&text, &id()))
    }

    pub fn available() -> bool {
        config_home().is_some()
    }

    pub fn turn_on() -> Result<(), String> {
        let (path, text) = match read_now() {
            Some(found) => found,
            None => (all().pop().ok_or("no home folder")?, String::new()),
        };
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        }
        std::fs::write(&path, put_first(&text, &id()))
            .map_err(|e| format!("{}: {e}", path.display()))?;
        crate::applog::info(&format!(
            "default terminal: on, first in {}",
            path.display()
        ));
        Ok(())
    }

    pub fn turn_off() -> Result<(), String> {
        let id = id();
        for path in all() {
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let left = take_out(&text, &id);
            if left == text {
                continue;
            }
            let result = if left.trim().is_empty() {
                std::fs::remove_file(&path)
            } else {
                std::fs::write(&path, left)
            };
            result.map_err(|e| format!("{}: {e}", path.display()))?;
        }
        crate::applog::info("default terminal: off, out of the xdg-terminals lists");
        Ok(())
    }
}

#[cfg(target_os = "linux")]
pub use io::{available, is_on, turn_off, turn_on};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_entry_is_the_packages_or_the_flatpaks() {
        assert_eq!(entry_id(None), "termpaper.desktop");
        assert_eq!(entry_id(Some("")), "termpaper.desktop");
        assert_eq!(
            entry_id(Some("com.termpaper.app")),
            "com.termpaper.app.desktop"
        );
    }

    #[test]
    fn each_desktops_own_list_comes_before_the_shared_one() {
        let home = Path::new("/h/.config");
        assert_eq!(
            lists(home, Some("ubuntu:GNOME")),
            vec![
                home.join("ubuntu-xdg-terminals.list"),
                home.join("gnome-xdg-terminals.list"),
                home.join("xdg-terminals.list"),
            ]
        );
        assert_eq!(lists(home, None), vec![home.join("xdg-terminals.list")]);
    }

    #[test]
    fn on_puts_termpaper_first_and_keeps_the_rest() {
        let id = "termpaper.desktop";
        let text = "# mine\nkitty.desktop\n+termpaper.desktop:new-window\n-termpaper.desktop\nfoot.desktop\n";
        let on = put_first(text, id);
        assert_eq!(
            on,
            "termpaper.desktop\n# mine\nkitty.desktop\nfoot.desktop\n"
        );
        assert!(first_is(&on, id));
        assert!(!first_is(text, id));
        assert!(first_is("# c\n\n+termpaper.desktop\n", id));
        assert_eq!(put_first(&on, id), on, "once is enough");
    }

    #[test]
    fn off_takes_only_termpaper_out() {
        let id = "termpaper.desktop";
        assert_eq!(
            take_out("termpaper.desktop\nkitty.desktop\n", id),
            "kitty.desktop\n"
        );
        assert_eq!(take_out("termpaper.desktop\n", id).trim(), "");
        assert_eq!(take_out("kitty.desktop\n", id), "kitty.desktop\n");
    }
}
