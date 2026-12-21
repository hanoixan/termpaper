//! Shells files (reference/designs/shell-config.md): the shells Termpaper offers, from the file it ships
//! for the platform (src-tauri/shells/<platform>.json) and the user's own `shells.json`, which adds to it
//! or changes it by id. This module reads, checks, merges and resolves them; shell.rs finds the files.
//!
//! Both files have settings.json's format: JSON (a byte order mark allowed), no comments; keys this
//! does not know (a `"//"` note) are ignored.

use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

/// The file Termpaper ships for this platform, built in: what is offered when the installed copy is
/// missing or cannot be read (a development build run from elsewhere, a damaged install).
#[cfg(windows)]
pub const BUILT_IN: &str = include_str!("../shells/windows.json");
#[cfg(target_os = "macos")]
pub const BUILT_IN: &str = include_str!("../shells/macos.json");
#[cfg(all(unix, not(target_os = "macos")))]
pub const BUILT_IN: &str = include_str!("../shells/linux.json");

/// This platform's name as entries' `platforms` give it.
pub const PLATFORM: &str = if cfg!(windows) {
    "windows"
} else if cfg!(target_os = "macos") {
    "macos"
} else {
    "linux"
};

const PLATFORMS: [&str; 3] = ["windows", "linux", "macos"];

/// One entry of a shells file as written: every field but `id` may be left out (a user entry that
/// changes a shipped one names only what it changes).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Entry {
    pub id: String,
    pub name: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub cwd: Option<String>,
    pub env: Option<Vec<(String, String)>>,
    /// The shell's icon: a path relative to the file that names it, or a full one (`icon_path`).
    pub icon: Option<String>,
    /// The folder of the file that gave `icon` (none for the built-in copy, which has no folder).
    pub icon_base: Option<PathBuf>,
    pub platforms: Option<Vec<String>>,
    /// Offered only when its command is found (on PATH, or its path exists): true when left out.
    pub only_if_found: Option<bool>,
    /// Offered, and started, by the full path its command is found at on PATH.
    pub full_path: Option<bool>,
    pub hidden: Option<bool>,
    pub order: Option<f64>,
    /// The heading it is listed under (`SSH` for ssh_hosts.rs's), none for the plain list.
    pub group: Option<String>,
    /// An SSH host's name (ssh_hosts.rs): its pane starts `ssh` for it, with its options below.
    pub ssh_host: Option<String>,
    /// Prompt marks over ssh: true or false once the user has said, none before (asked at its first pane).
    pub ssh_marks: Option<bool>,
    /// A tmux session per pane on the remote.
    pub ssh_tmux: Option<bool>,
}

/// An SSH host's options, as a shell carries them (ssh_hosts.rs).
#[derive(Clone, Debug, PartialEq)]
pub struct Ssh {
    pub host: String,
    /// ssh's own options before the host (the entry's `args`: `-F` for another config).
    pub options: Vec<String>,
    pub marks: Option<bool>,
    pub tmux: bool,
}

/// A shell as offered: what the menus list and a pane starts.
#[derive(Clone, Debug, PartialEq)]
pub struct Shell {
    pub id: String,
    pub name: String,
    /// The program, as started: the command as written, or its full path with `fullPath`.
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Vec<(String, String)>,
    /// The icon as its file wrote it.
    pub icon: Option<String>,
    /// The icon's file (`icon_path`); None when none is named, or the one named is not usable (`load`):
    /// the shell then takes one made from its name (shell.rs `made_icons`).
    pub icon_file: Option<PathBuf>,
    /// What a pane, a window set or Settings' Default shell keeps for it (`reference_of`).
    pub reference: String,
    pub group: Option<String>,
    pub ssh: Option<Ssh>,
}

impl Shell {
    /// Whether it starts as its program alone, as every shell did before shells files.
    pub fn plain(&self) -> bool {
        self.ssh.is_none() && self.args.is_empty() && self.env.is_empty() && self.cwd.is_none()
    }
}

/// What a pane keeps for a shell: its command alone when the shell is plain (as every stored shell was
/// before shells files, so those keep working), else `command#id`, which a pane can start again by its
/// id and, should the id be gone, by its command.
pub fn reference_of(shell: &Shell) -> String {
    if shell.plain() {
        shell.command.clone()
    } else {
        format!("{}#{}", shell.command, shell.id)
    }
}

/// A reference's command and, for a `command#id` one, its id.
pub fn split_reference(reference: &str) -> (&str, Option<&str>) {
    match reference.rfind('#') {
        Some(at) if at > 0 && valid_id(&reference[at + 1..]) => {
            (&reference[..at], Some(&reference[at + 1..]))
        }
        _ => (reference, None),
    }
}

/// An id: 1 to 64 of ASCII letters, digits, `.`, `_` and `-`.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// The program name a recipe matches: the file's name alone, lower case, without `.exe`.
pub fn program_name(path: &str) -> String {
    let base = path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .to_lowercase();
    base.strip_suffix(".exe")
        .map(str::to_string)
        .unwrap_or(base)
}

/// A file's `recipeShells`: each name a recipe's code block may give (`sh`, `pwsh`, `cmd` or the user's
/// own) and the programs it stands for. None when the file has none or cannot be read; a name whose value
/// is not a list of program names is a problem, and so is each item of a list that is not a string.
fn recipe_shells_of(
    text: &str,
    label: &str,
    problems: &mut Vec<String>,
) -> Option<Map<String, Value>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Ok(Value::Object(mut top)) = serde_json::from_str::<Value>(text) else {
        return None;
    };
    match top.remove("recipeShells") {
        Some(Value::Object(m)) => Some(m),
        Some(_) => {
            problems.push(format!(
                "{label}: \"recipeShells\" is not an object: left out"
            ));
            None
        }
        None => None,
    }
}

/// The recipe shells (recipes/recipe.ts): the built-in copy's (`BUILT_IN`), so `sh`, `pwsh` and `cmd` are
/// there whatever file is installed (an older one, found by a development build, has none), then the
/// installed shipped file's and the user's over them, each name replacing the one before it; every program
/// as `program_name` gives it. And the problems found.
pub fn recipe_shells(
    shipped: &str,
    user: Option<&str>,
    user_label: &str,
) -> (std::collections::BTreeMap<String, Vec<String>>, Vec<String>) {
    let mut problems = Vec::new();
    let mut out = std::collections::BTreeMap::new();
    let files = [
        (Some(BUILT_IN), "the built-in shells"),
        (Some(shipped), "the shipped shells file"),
        (user, user_label),
    ];
    for (text, label) in files {
        let Some(map) = text.and_then(|t| recipe_shells_of(t, label, &mut problems)) else {
            continue;
        };
        for (name, value) in map {
            let Value::Array(items) = value else {
                problems.push(format!(
                    "{label}: recipe shell \"{name}\" is not a list of programs: left out"
                ));
                continue;
            };
            let mut programs = Vec::new();
            for item in items {
                match item {
                    Value::String(p) if !p.trim().is_empty() => programs.push(program_name(p.trim())),
                    other => problems.push(format!(
                        "{label}: recipe shell \"{name}\": {other} is not a program's name: left out"
                    )),
                }
            }
            out.insert(name.to_lowercase(), programs);
        }
    }
    (out, problems)
}

/// A file's entries, or why the whole file cannot be read (not JSON, not an object, no `shells` list).
/// An entry that cannot be taken is left out, and why is in the problems, each starting with `label`.
pub fn parse(text: &str, label: &str) -> Result<(Vec<Entry>, Vec<String>), String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let value: Value =
        serde_json::from_str(text).map_err(|e| format!("{label}: not valid JSON: {e}"))?;
    let Value::Object(top) = value else {
        return Err(format!("{label}: not a JSON object"));
    };
    let Some(list) = top.get("shells") else {
        return Err(format!("{label}: it has no \"shells\" list"));
    };
    let Value::Array(items) = list else {
        return Err(format!("{label}: \"shells\" is not a list"));
    };
    let mut entries: Vec<Entry> = Vec::new();
    let mut problems = Vec::new();
    for (i, item) in items.iter().enumerate() {
        match entry(item) {
            Ok(e) if entries.iter().any(|x| x.id == e.id) => problems.push(format!(
                "{label}: shell {} (\"{}\"): its id is used before it in the file: left out",
                i + 1,
                e.id
            )),
            Ok(e) => entries.push(e),
            Err(why) => problems.push(format!("{label}: shell {}: {why}: left out", i + 1)),
        }
    }
    Ok((entries, problems))
}

fn entry(item: &Value) -> Result<Entry, String> {
    let Value::Object(o) = item else {
        return Err("not a JSON object".into());
    };
    let id = match o.get("id") {
        Some(Value::String(id)) if valid_id(id) => id.clone(),
        Some(Value::String(id)) => {
            return Err(format!(
                "its id \"{id}\" is not 1 to 64 letters, digits, '.', '_' or '-'"
            ))
        }
        Some(_) => return Err("its id is not text".into()),
        None => return Err("it has no id".into()),
    };
    let named = |why: String| format!("\"{id}\": {why}");
    let text = |key: &str| -> Result<Option<String>, String> {
        match o.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) => Ok(Some(s.clone())),
            Some(_) => Err(named(format!("\"{key}\" is not text"))),
        }
    };
    let flag = |key: &str| -> Result<Option<bool>, String> {
        match o.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::Bool(b)) => Ok(Some(*b)),
            Some(_) => Err(named(format!("\"{key}\" is not true or false"))),
        }
    };
    let texts = |key: &str| -> Result<Option<Vec<String>>, String> {
        match o.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::Array(a)) => a
                .iter()
                .map(|v| v.as_str().map(str::to_string))
                .collect::<Option<Vec<_>>>()
                .map(Some)
                .ok_or_else(|| named(format!("\"{key}\" is not a list of text"))),
            Some(_) => Err(named(format!("\"{key}\" is not a list of text"))),
        }
    };
    let env = match o.get("env") {
        None | Some(Value::Null) => None,
        Some(Value::Object(m)) => Some(env_of(m).map_err(named)?),
        Some(_) => return Err(named("\"env\" is not an object of names and text".into())),
    };
    let order = match o.get("order") {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => n.as_f64(),
        Some(_) => return Err(named("\"order\" is not a number".into())),
    };
    let command = text("command")?;
    if command.as_deref().is_some_and(|c| c.trim().is_empty()) {
        return Err(named("its command is empty".into()));
    }
    let platforms = texts("platforms")?;
    if let Some(unknown) = platforms
        .iter()
        .flatten()
        .find(|p| !PLATFORMS.contains(&p.as_str()))
    {
        return Err(named(format!(
            "\"platforms\" has \"{unknown}\": only windows, linux and macos"
        )));
    }
    Ok(Entry {
        name: text("name")?,
        command,
        args: texts("args")?,
        cwd: text("cwd")?,
        env,
        icon: text("icon")?,
        // Set by `load`, which knows the file's folder.
        icon_base: None,
        platforms,
        only_if_found: flag("onlyIfFound")?,
        full_path: flag("fullPath")?,
        hidden: flag("hidden")?,
        order,
        group: text("group")?,
        ssh_host: text("sshHost")?,
        ssh_marks: flag("sshMarks")?,
        ssh_tmux: flag("sshTmux")?,
        id,
    })
}

fn env_of(m: &Map<String, Value>) -> Result<Vec<(String, String)>, String> {
    m.iter()
        .map(|(k, v)| match v {
            Value::String(s) if !k.is_empty() && !k.contains('=') => Ok((k.clone(), s.clone())),
            Value::String(_) => Err(format!("\"env\" has a name that cannot be one: \"{k}\"")),
            _ => Err(format!("\"env\": \"{k}\" is not text")),
        })
        .collect()
}

/// The user's entries over the shipped ones: an entry with a shipped id changes what it names of that
/// shell (`"hidden": true` alone hides it); one with a new id is added after the shipped ones.
pub fn merge(shipped: Vec<Entry>, user: Vec<Entry>) -> Vec<Entry> {
    let mut merged = shipped;
    for over in user {
        match merged.iter_mut().find(|e| e.id == over.id) {
            Some(base) => overlay(base, over),
            None => merged.push(over),
        }
    }
    merged
}

fn overlay(base: &mut Entry, over: Entry) {
    fn take<T>(base: &mut Option<T>, over: Option<T>) {
        if over.is_some() {
            *base = over;
        }
    }
    take(&mut base.name, over.name);
    take(&mut base.command, over.command);
    take(&mut base.args, over.args);
    take(&mut base.cwd, over.cwd);
    take(&mut base.env, over.env);
    // An icon is the folder's of the file that named it: a user's icon is beside the user's file.
    if over.icon.is_some() {
        base.icon = over.icon;
        base.icon_base = over.icon_base;
    }
    take(&mut base.platforms, over.platforms);
    take(&mut base.only_if_found, over.only_if_found);
    take(&mut base.full_path, over.full_path);
    take(&mut base.hidden, over.hidden);
    take(&mut base.order, over.order);
    take(&mut base.group, over.group);
    take(&mut base.ssh_host, over.ssh_host);
    take(&mut base.ssh_marks, over.ssh_marks);
    take(&mut base.ssh_tmux, over.ssh_tmux);
}

/// The shells offered on `platform` from the merged entries: not hidden, for this platform, and (unless
/// `onlyIfFound` is false) found by `locate`, which gives a command's full path. Ordered by `order`
/// (0 when left out), the file's order among equals. An entry without a command, or with a name an
/// earlier shell has, is left out with a problem.
pub fn resolve(
    entries: &[Entry],
    platform: &str,
    locate: impl Fn(&str) -> Option<String>,
) -> (Vec<Shell>, Vec<String>) {
    let mut shells: Vec<(f64, Shell)> = Vec::new();
    let mut problems = Vec::new();
    for e in entries {
        if e.hidden == Some(true) {
            continue;
        }
        if let Some(platforms) = &e.platforms {
            if !platforms.iter().any(|p| p == platform) {
                continue;
            }
        }
        let Some(command) = e.command.clone() else {
            problems.push(format!("shell \"{}\" has no command: left out", e.id));
            continue;
        };
        let found = if e.only_if_found != Some(false) || e.full_path == Some(true) {
            match locate(&command) {
                Some(path) => Some(path),
                None if e.only_if_found != Some(false) => continue,
                None => None,
            }
        } else {
            None
        };
        let command = match (e.full_path == Some(true), found) {
            (true, Some(path)) => path,
            _ => command,
        };
        let name = e.name.clone().unwrap_or_else(|| e.id.clone());
        if shells
            .iter()
            .any(|(_, s)| s.name.eq_ignore_ascii_case(&name))
        {
            problems.push(format!(
                "shell \"{}\": the name \"{name}\" is another shell's: left out",
                e.id
            ));
            continue;
        }
        let mut shell = Shell {
            id: e.id.clone(),
            name,
            command,
            args: e.args.clone().unwrap_or_default(),
            cwd: e.cwd.clone().filter(|c| !c.trim().is_empty()),
            env: e.env.clone().unwrap_or_default(),
            icon: e.icon.clone(),
            icon_file: e
                .icon
                .as_deref()
                .and_then(|icon| icon_path(icon, e.icon_base.as_deref())),
            reference: String::new(),
            group: e.group.clone(),
            ssh: e.ssh_host.clone().map(|host| Ssh {
                host,
                options: e.args.clone().unwrap_or_default(),
                marks: e.ssh_marks,
                tmux: e.ssh_tmux.unwrap_or(false),
            }),
        };
        shell.reference = reference_of(&shell);
        shells.push((e.order.unwrap_or(0.0), shell));
    }
    // A stable sort: equals keep the files' order.
    shells.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    (shells.into_iter().map(|(_, s)| s).collect(), problems)
}

/// Where an entry's `icon` is: a full path as it is, a relative one in `base` (the folder of the file
/// that named it). None for a blank icon, or a relative one with no folder (the built-in copy's).
pub fn icon_path(icon: &str, base: Option<&Path>) -> Option<PathBuf> {
    let icon = icon.trim();
    if icon.is_empty() {
        return None;
    }
    let path = Path::new(icon);
    if path.is_absolute() {
        Some(path.to_path_buf())
    } else {
        base.map(|b| b.join(path))
    }
}

/// The icon file types a page can show as an image: SVG and PNG.
pub fn icon_type(path: &Path) -> Option<&'static str> {
    match path
        .extension()?
        .to_string_lossy()
        .to_ascii_lowercase()
        .as_str()
    {
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        _ => None,
    }
}

/// The largest icon file read.
pub const ICON_MAX_BYTES: u64 = 256 * 1024;

/// Whether `path` is an icon Termpaper can show: an SVG or PNG file of at most `ICON_MAX_BYTES`.
pub fn check_icon(path: &Path) -> Result<(), String> {
    if icon_type(path).is_none() {
        return Err("not an .svg or .png file".into());
    }
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    if meta.len() > ICON_MAX_BYTES {
        return Err(format!("larger than {} KB", ICON_MAX_BYTES / 1024));
    }
    Ok(())
}

/// The text of a user file: none (no file), or what reading it gave.
pub enum UserFile {
    None,
    Text(String),
    Unreadable(String),
}

/// Where the two files are: each one's text and name, and its folder, which its icons are relative to
/// (None for the built-in copy).
pub struct Files<'a> {
    pub shipped: &'a str,
    pub shipped_label: &'a str,
    pub shipped_dir: Option<&'a Path>,
    pub user: UserFile,
    pub user_label: &'a str,
    pub user_dir: Option<&'a Path>,
    /// Shells made rather than read (ssh_hosts.rs): over the shipped ones, under the user's.
    pub made: Vec<Entry>,
}

fn with_icon_base(mut entries: Vec<Entry>, dir: Option<&Path>) -> Vec<Entry> {
    for e in &mut entries {
        e.icon_base = dir.map(Path::to_path_buf);
    }
    entries
}

/// The shells offered from the shipped file's text (the installed copy, else `BUILT_IN`) and the user's
/// file, and every problem found. A user file that cannot be read or parsed adds nothing: the shipped
/// shells are offered as they are. An icon that `check_icon` refuses is a problem, and the shell takes one
/// made from its name (shell.rs `made_icons`); so is an icon a file names that cannot be found, but for the
/// built-in copy's (it has no folder).
pub fn load(
    files: Files,
    platform: &str,
    locate: impl Fn(&str) -> Option<String>,
    check_icon: impl Fn(&Path) -> Result<(), String>,
) -> (Vec<Shell>, Vec<String>) {
    let Files {
        shipped,
        shipped_label,
        shipped_dir,
        user,
        user_label,
        user_dir,
        made,
    } = files;
    let mut problems = Vec::new();
    let base = match parse(shipped, shipped_label) {
        Ok((entries, mut p)) => {
            problems.append(&mut p);
            with_icon_base(entries, shipped_dir)
        }
        Err(why) => {
            problems.push(why);
            parse(BUILT_IN, "the built-in shells")
                .map(|(e, _)| e)
                .unwrap_or_default()
        }
    };
    let own = match user {
        UserFile::None => Vec::new(),
        UserFile::Unreadable(why) => {
            problems.push(format!("{user_label}: could not be read: {why}"));
            Vec::new()
        }
        UserFile::Text(text) => match parse(&text, user_label) {
            Ok((entries, mut p)) => {
                problems.append(&mut p);
                with_icon_base(entries, user_dir)
            }
            Err(why) => {
                problems.push(why);
                Vec::new()
            }
        },
    };
    let (mut shells, mut p) = resolve(&merge(merge(base, made), own), platform, locate);
    problems.append(&mut p);
    for shell in &mut shells {
        if let Some(file) = &shell.icon_file {
            if let Err(why) = check_icon(file) {
                problems.push(format!(
                    "shell \"{}\": its icon {}: {why}: one made from its name instead",
                    shell.id,
                    file.display()
                ));
                shell.icon_file = None;
            }
        }
    }
    (shells, problems)
}

/// What a pane given `reference` starts: the shell it names (by `#id`, else the shell whose reference it
/// is, else the first whose command it is), or its command alone, as before shells files.
pub fn launch_for<'a>(shells: &'a [Shell], reference: &str) -> Option<&'a Shell> {
    let (command, id) = split_reference(reference);
    if let Some(id) = id {
        return shells.iter().find(|s| s.id == id);
    }
    let same = |a: &str, b: &str| {
        if cfg!(windows) {
            a.eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };
    shells
        .iter()
        .find(|s| same(&s.reference, command))
        .or_else(|| shells.iter().find(|s| same(&s.command, command)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(text: &str) -> Vec<Entry> {
        let (e, problems) = parse(text, "test").expect("parses");
        assert!(problems.is_empty(), "{problems:?}");
        e
    }

    /// Every command found, at `/found/<command>`.
    fn everywhere(command: &str) -> Option<String> {
        Some(format!("/found/{command}"))
    }

    const SHIPPED_DIR: &str = if cfg!(windows) {
        r"C:\Termpaper\shells"
    } else {
        "/opt/termpaper/shells"
    };
    const USER_DIR: &str = if cfg!(windows) {
        r"C:\Users\me\config"
    } else {
        "/home/me/.config/termpaper"
    };

    /// The two files as `load` takes them: `shipped` in SHIPPED_DIR, the user's in USER_DIR.
    fn files(shipped: &str, user: UserFile) -> Files<'_> {
        Files {
            shipped,
            shipped_label: "shipped",
            shipped_dir: Some(Path::new(SHIPPED_DIR)),
            user,
            user_label: "mine.json",
            user_dir: Some(Path::new(USER_DIR)),
            made: Vec::new(),
        }
    }

    /// Every icon taken.
    fn no_icons(_: &Path) -> Result<(), String> {
        Ok(())
    }

    fn names(shells: &[Shell]) -> Vec<&str> {
        shells.iter().map(|s| s.name.as_str()).collect()
    }

    const SHIPPED: &str = r#"{ "shells": [
        { "id": "pwsh", "name": "PowerShell", "command": "pwsh.exe" },
        { "id": "cmd", "name": "Command Prompt", "command": "cmd.exe" },
        { "id": "bash", "name": "Bash", "command": "bash.exe", "fullPath": true }
    ] }"#;

    #[test]
    fn recipe_shells_come_from_the_shipped_file_and_the_users_replaces_them_by_name() {
        let shipped =
            r#"{ "shells": [], "recipeShells": { "sh": ["bash", "zsh"], "cmd": ["cmd.exe"] } }"#;
        let user = r#"{ "shells": [], "recipeShells": { "sh": ["Bash.EXE"], "py": ["python", 3], "bad": "x" } }"#;
        let (map, problems) = recipe_shells(shipped, Some(user), "mine");
        assert_eq!(map.get("sh").unwrap(), &vec!["bash".to_string()]);
        assert_eq!(map.get("cmd").unwrap(), &vec!["cmd".to_string()]);
        assert_eq!(map.get("py").unwrap(), &vec!["python".to_string()]);
        assert!(!map.contains_key("bad"));
        assert_eq!(problems.len(), 2, "{problems:?}");
        // An installed file without any (an older one) keeps the built-in names.
        let (map, _) = recipe_shells(r#"{ "shells": [] }"#, None, "mine");
        assert!(map["sh"].contains(&"bash".to_string()));
        // A user file that cannot be read keeps the shipped names.
        let (map, _) = recipe_shells(shipped, Some("not json"), "mine");
        assert_eq!(map.get("sh").unwrap().len(), 2);
    }

    #[test]
    fn the_shipped_files_name_the_recipe_shells_sh_pwsh_and_cmd() {
        for text in [
            include_str!("../shells/windows.json"),
            include_str!("../shells/linux.json"),
            include_str!("../shells/macos.json"),
        ] {
            let (map, problems) = recipe_shells(text, None, "shipped");
            assert!(problems.is_empty(), "{problems:?}");
            assert!(map["sh"].contains(&"bash".to_string()));
            assert!(map["pwsh"].contains(&"pwsh".to_string()));
            assert!(map["cmd"].contains(&"cmd".to_string()));
        }
    }

    #[test]
    fn the_shipped_files_parse_and_list_todays_shells() {
        for (file, text) in [
            ("windows", include_str!("../shells/windows.json")),
            ("linux", include_str!("../shells/linux.json")),
            ("macos", include_str!("../shells/macos.json")),
        ] {
            let (e, problems) = parse(text, file).expect(file);
            assert!(problems.is_empty(), "{file}: {problems:?}");
            let (shells, problems) = resolve(&e, file, everywhere);
            assert!(problems.is_empty(), "{file}: {problems:?}");
            let expected: &[&str] = if file == "windows" {
                &["PowerShell", "Windows PowerShell", "Command Prompt", "Bash"]
            } else {
                &["Bash", "Zsh", "Fish"]
            };
            assert_eq!(names(&shells), expected, "{file}");
            assert!(
                shells.iter().all(Shell::plain),
                "{file}: every shipped shell is plain"
            );
        }
    }

    #[test]
    fn shipped_shells_keep_the_references_panes_stored_before() {
        let (shells, _) = resolve(&entries(SHIPPED), "windows", |c| {
            (c != "pwsh.exe").then(|| format!(r"C:\Windows\System32\{c}"))
        });
        // pwsh not found: not offered. cmd by its bare name, bash by its full path, as list_shells gave.
        assert_eq!(names(&shells), ["Command Prompt", "Bash"]);
        assert_eq!(shells[0].reference, "cmd.exe");
        assert_eq!(shells[1].reference, r"C:\Windows\System32\bash.exe");
        assert_eq!(shells[1].command, r"C:\Windows\System32\bash.exe");
    }

    #[test]
    fn parses_every_field() {
        let e = entries(
            r#"{ "//": "a note", "shells": [{
            "id": "wsl-ubuntu", "name": "Ubuntu", "command": "wsl.exe", "args": ["-d", "Ubuntu"],
            "cwd": "~", "env": { "A": "1" }, "icon": "icons/ubuntu.png", "platforms": ["windows"],
            "onlyIfFound": false, "fullPath": false, "hidden": false, "order": -1, "future": 3 }] }"#,
        );
        assert_eq!(
            e[0],
            Entry {
                id: "wsl-ubuntu".into(),
                name: Some("Ubuntu".into()),
                command: Some("wsl.exe".into()),
                args: Some(vec!["-d".into(), "Ubuntu".into()]),
                cwd: Some("~".into()),
                env: Some(vec![("A".into(), "1".into())]),
                icon: Some("icons/ubuntu.png".into()),
                platforms: Some(vec!["windows".into()]),
                only_if_found: Some(false),
                full_path: Some(false),
                hidden: Some(false),
                order: Some(-1.0),
                icon_base: None,
                ..Entry::default()
            }
        );
    }

    #[test]
    fn a_byte_order_mark_is_not_part_of_the_json() {
        assert_eq!(entries("\u{feff}{\"shells\": []}"), vec![]);
    }

    #[test]
    fn a_file_that_cannot_be_read_says_why() {
        for (text, why) in [
            ("{ \"shells\": [ ", "not valid JSON"),
            ("[]", "not a JSON object"),
            ("{}", "no \"shells\" list"),
            ("{ \"shells\": {} }", "\"shells\" is not a list"),
            ("{ // a comment\n \"shells\": [] }", "not valid JSON"),
        ] {
            let err = parse(text, "my shells.json").unwrap_err();
            assert!(
                err.starts_with("my shells.json: ") && err.contains(why),
                "{text}: {err}"
            );
        }
    }

    #[test]
    fn a_bad_entry_is_left_out_and_the_rest_kept() {
        let (e, problems) = parse(
            r#"{ "shells": [
                { "id": "ok", "command": "a" },
                { "name": "no id" },
                { "id": "bad id!" },
                { "id": "args", "args": "-l" },
                { "id": "env", "env": { "A": 1 } },
                { "id": "where", "platforms": ["beos"] },
                { "id": "empty", "command": " " },
                { "id": "flag", "hidden": "yes" },
                "text",
                { "id": "ok", "command": "again" }
            ] }"#,
            "f",
        )
        .unwrap();
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].command.as_deref(), Some("a"));
        assert_eq!(problems.len(), 9, "{problems:#?}");
        assert!(problems[0].contains("shell 2: it has no id"));
        assert!(problems[2].contains("\"args\" is not a list of text"));
        assert!(problems[8].contains("its id is used before it"));
    }

    #[test]
    fn a_user_entry_changes_only_what_it_names() {
        let merged = merge(
            entries(SHIPPED),
            entries(
                r#"{ "shells": [{ "id": "cmd", "name": "cmd", "args": ["/k", "prompt $g"] }] }"#,
            ),
        );
        let (shells, _) = resolve(&merged, "windows", everywhere);
        let cmd = shells.iter().find(|s| s.id == "cmd").unwrap();
        assert_eq!(cmd.name, "cmd");
        assert_eq!(cmd.command, "cmd.exe");
        assert_eq!(cmd.args, ["/k", "prompt $g"]);
        // No longer plain: its reference names it.
        assert_eq!(cmd.reference, "cmd.exe#cmd");
        assert_eq!(
            names(&shells),
            ["PowerShell", "cmd", "Bash"],
            "it keeps its place"
        );
    }

    #[test]
    fn a_user_entry_can_hide_a_shipped_shell_and_new_ids_are_added() {
        let merged = merge(
            entries(SHIPPED),
            entries(
                r#"{ "shells": [
                { "id": "pwsh", "hidden": true },
                { "id": "nu", "name": "Nushell", "command": "nu" },
                { "id": "first", "name": "First", "command": "first", "order": -1 }
            ] }"#,
            ),
        );
        let (shells, problems) = resolve(&merged, "windows", everywhere);
        assert!(problems.is_empty());
        assert_eq!(
            names(&shells),
            ["First", "Command Prompt", "Bash", "Nushell"]
        );
    }

    #[test]
    fn platforms_and_only_if_found_choose_what_is_offered() {
        let e = entries(
            r#"{ "shells": [
            { "id": "a", "command": "a", "platforms": ["linux", "macos"] },
            { "id": "b", "command": "b", "platforms": ["windows"] },
            { "id": "c", "command": "c" },
            { "id": "d", "command": "d", "onlyIfFound": false }
        ] }"#,
        );
        let (shells, _) = resolve(&e, "windows", |_| None);
        // Nothing found: only d, which is offered anyway, by its name (the id when it has none).
        assert_eq!(names(&shells), ["d"]);
        assert_eq!(shells[0].command, "d");
        let (shells, _) = resolve(&e, "linux", everywhere);
        assert_eq!(names(&shells), ["a", "c", "d"]);
    }

    #[test]
    fn an_entry_with_no_command_or_a_taken_name_is_left_out() {
        let merged = merge(
            entries(SHIPPED),
            entries(
                r#"{ "shells": [{ "id": "new" }, { "id": "two", "name": "bash", "command": "x" }] }"#,
            ),
        );
        let (shells, problems) = resolve(&merged, "windows", everywhere);
        assert_eq!(names(&shells), ["PowerShell", "Command Prompt", "Bash"]);
        assert_eq!(problems.len(), 2, "{problems:?}");
        assert!(problems[0].contains("\"new\" has no command"));
        assert!(problems[1].contains("is another shell's"));
    }

    #[test]
    fn a_bad_user_file_leaves_the_shipped_shells() {
        for user in [
            UserFile::Text("{ not json".into()),
            UserFile::Unreadable("access denied".into()),
        ] {
            let (shells, problems) = load(files(SHIPPED, user), "windows", everywhere, no_icons);
            assert_eq!(names(&shells), ["PowerShell", "Command Prompt", "Bash"]);
            assert_eq!(problems.len(), 1);
            assert!(problems[0].starts_with("mine.json: "), "{problems:?}");
        }
        let (shells, problems) = load(
            files(SHIPPED, UserFile::None),
            "windows",
            everywhere,
            no_icons,
        );
        assert_eq!(shells.len(), 3);
        assert!(problems.is_empty());
    }

    #[test]
    fn a_damaged_shipped_file_falls_back_to_the_built_in_one() {
        let damaged = Files {
            shipped: "",
            shipped_label: "installed",
            ..files("", UserFile::None)
        };
        let (shells, problems) = load(damaged, PLATFORM, everywhere, no_icons);
        assert_eq!(problems.len(), 1);
        assert!(problems[0].starts_with("installed: "));
        let built_in = Files {
            shipped_dir: None,
            ..files(BUILT_IN, UserFile::None)
        };
        let (built_in, problems) = load(built_in, PLATFORM, everywhere, no_icons);
        assert_eq!(shells, built_in);
        // The shipped shells name no icon: theirs are made from their names (shell.rs `made_icons`).
        assert!(problems.is_empty(), "{problems:?}");
        assert!(built_in
            .iter()
            .all(|s| s.icon.is_none() && s.icon_file.is_none()));
    }

    #[test]
    fn an_icon_is_relative_to_the_file_that_names_it_or_a_full_path() {
        let shipped = r#"{ "shells": [
            { "id": "a", "command": "a", "icon": "icons/a.svg" },
            { "id": "b", "command": "b", "icon": "icons/b.svg" },
            { "id": "c", "command": "c" }
        ] }"#;
        let absolute = if cfg!(windows) {
            r"D:\\team\\c.png"
        } else {
            "/srv/team/c.png"
        };
        let user = format!(
            r#"{{ "shells": [
            {{ "id": "b", "icon": "my-icons/b.png" }},
            {{ "id": "c", "icon": "{absolute}" }},
            {{ "id": "d", "command": "d" }}
        ] }}"#
        );
        let (shells, problems) = load(
            files(shipped, UserFile::Text(user)),
            "windows",
            everywhere,
            no_icons,
        );
        assert!(problems.is_empty(), "{problems:?}");
        let file = |id: &str| {
            shells
                .iter()
                .find(|s| s.id == id)
                .unwrap()
                .icon_file
                .clone()
        };
        assert_eq!(file("a"), Some(Path::new(SHIPPED_DIR).join("icons/a.svg")));
        // Changed by the user: beside the user's file.
        assert_eq!(file("b"), Some(Path::new(USER_DIR).join("my-icons/b.png")));
        assert_eq!(
            file("c"),
            Some(PathBuf::from(absolute.replace("\\\\", "\\")))
        );
        assert_eq!(file("d"), None);
    }

    #[test]
    fn icon_paths_resolve_and_blank_ones_are_none() {
        let base = Path::new(SHIPPED_DIR);
        assert_eq!(
            icon_path("icons/x.svg", Some(base)),
            Some(base.join("icons/x.svg"))
        );
        assert_eq!(icon_path("  ", Some(base)), None);
        assert_eq!(icon_path("icons/x.svg", None), None);
        let absolute = if cfg!(windows) { r"C:\x.svg" } else { "/x.svg" };
        assert_eq!(icon_path(absolute, None), Some(PathBuf::from(absolute)));
    }

    #[test]
    fn a_missing_or_unusable_icon_is_a_problem_and_none_taken() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-icons-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("icons")).unwrap();
        std::fs::write(
            dir.join("icons/ok.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
        )
        .unwrap();
        std::fs::write(
            dir.join("icons/big.png"),
            vec![0u8; ICON_MAX_BYTES as usize + 1],
        )
        .unwrap();
        std::fs::write(dir.join("icons/doc.txt"), "x").unwrap();
        let user = r#"{ "shells": [
            { "id": "ok", "command": "ok", "icon": "icons/ok.svg" },
            { "id": "gone", "command": "gone", "icon": "icons/gone.svg" },
            { "id": "big", "command": "big", "icon": "icons/big.png" },
            { "id": "doc", "command": "doc", "icon": "icons/doc.txt" }
        ] }"#;
        let mine = Files {
            user_dir: Some(dir.as_path()),
            ..files(r#"{ "shells": [] }"#, UserFile::Text(user.into()))
        };
        let (shells, problems) = load(mine, "linux", everywhere, check_icon);
        let file = |id: &str| {
            shells
                .iter()
                .find(|s| s.id == id)
                .unwrap()
                .icon_file
                .clone()
        };
        assert_eq!(file("ok"), Some(dir.join("icons/ok.svg")));
        assert_eq!((file("gone"), file("big"), file("doc")), (None, None, None));
        assert_eq!(problems.len(), 3, "{problems:#?}");
        assert!(problems
            .iter()
            .all(|p| p.ends_with("one made from its name instead")));
        assert!(problems[1].contains("larger than 256 KB"));
        assert!(problems[2].contains("not an .svg or .png file"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_shipped_files_name_no_icons_theirs_are_made() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("shells");
        for file in ["windows", "linux", "macos"] {
            let text = std::fs::read_to_string(dir.join(format!("{file}.json"))).unwrap();
            let (entries, _) = parse(&text, file).unwrap();
            assert!(!entries.is_empty(), "{file}");
            for e in entries {
                assert_eq!(e.icon, None, "{file}: {}", e.id);
            }
        }
        assert!(!dir.join("icons").exists(), "no icons are shipped");
    }

    #[test]
    fn references_split_into_command_and_id() {
        assert_eq!(split_reference("cmd.exe"), ("cmd.exe", None));
        assert_eq!(
            split_reference("wsl.exe#wsl-ubuntu"),
            ("wsl.exe", Some("wsl-ubuntu"))
        );
        // A '#' that is not before an id is the path's own.
        assert_eq!(
            split_reference("/opt/c# tools/sh"),
            ("/opt/c# tools/sh", None)
        );
        assert_eq!(split_reference("#x"), ("#x", None));
    }

    #[test]
    fn a_pane_finds_its_shell_by_id_then_reference_then_command() {
        let merged = merge(
            entries(SHIPPED),
            entries(
                r#"{ "shells": [
                { "id": "pwsh", "args": ["-NoLogo"] },
                { "id": "cmd2", "name": "cmd 2", "command": "cmd.exe", "args": ["/k"] }
            ] }"#,
            ),
        );
        let (shells, _) = resolve(&merged, "windows", everywhere);
        let id = |r: &str| launch_for(&shells, r).map(|s| s.id.as_str());
        assert_eq!(id("cmd.exe#cmd2"), Some("cmd2"));
        // The plain cmd's reference is its command: a pane stored with it starts the plain cmd.
        assert_eq!(id("cmd.exe"), Some("cmd"));
        // pwsh changed by the user: a pane stored before with plain pwsh.exe starts it as changed.
        assert_eq!(id("pwsh.exe"), Some("pwsh"));
        assert_eq!(id("cmd.exe#gone"), None);
        assert_eq!(id("fish.exe"), None);
    }
}
