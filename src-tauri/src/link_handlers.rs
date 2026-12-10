//! What the system would open a file: link's target with (links.rs), and where the target lives, asked of the
//! system without opening the target:
//! - the handler: Windows' file association (`AssocQueryStringW`), macOS's LaunchServices (NSWorkspace's
//!   application for the URL), Linux's default application for the file's MIME type (GIO, as `xdg-mime`);
//! - the mount: Windows' drive type (`GetDriveTypeW`), Linux's mount table (`/proc/self/mounts`), macOS's
//!   (`getmntinfo` without waiting), so a network share is refused before anything on it is touched, and a
//!   Windows-format or network file system's execute bits (set on every file there) are not taken for programs.
//!
//! The owner's rule: a handler that runs code or connects somewhere (`runs_code`: an interpreter, a shell or a
//! terminal, a script host, an installer, Remote Desktop and other remote-access clients, a disk image
//! mounter, a Java launcher) refuses the link, as a program's type does (links.rs `PROGRAM_EXTENSIONS`):
//! either rule refuses. The handler found is the one the link then opens with (`open_with`).

use std::path::Path;

/// The program the system would open a file with: its name as shown, and the program's own name (its file,
/// lower case, without `.exe` or `.app`), which `runs_code` judges.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handler {
    pub shown: String,
    pub program: String,
    /// The application itself, which the link is then opened with (links.rs): Linux's desktop entry id, macOS's
    /// application bundle; None on Windows, where ShellExecute uses the same association.
    pub app: Option<String>,
}

/// Handlers that run code or connect somewhere, by program name (lower case, `.exe` and `.app` taken off): an
/// entry ending in `*` matches any name it begins.
pub const CODE_RUNNERS: &[&str] = &[
    // Interpreters and script hosts
    "py",
    "pyw",
    "python*",
    "pythonw*",
    "pypy*",
    "python launcher",
    "wscript",
    "cscript",
    "mshta",
    "powershell*",
    "pwsh",
    "perl",
    "wperl",
    "ruby*",
    "wish*",
    "tclsh*",
    "node",
    "deno",
    "bun",
    "php*",
    "lua*",
    "osascript",
    "script editor",
    "applescript*",
    "automator*",
    "shortcuts",
    "autohotkey*",
    "autoit3*",
    "rundll32",
    "regsvr32",
    "regedit",
    "control",
    "mmc",
    "hh",
    "msdt",
    "java",
    "javaw",
    "javaws",
    "jp2launcher",
    "jar launcher",
    "icedtea*",
    "itweb*",
    "wine*",
    "mono",
    "dotnet",
    // Runners that run the file or script given them (web-links review, round 4)
    "ipython*",
    "jupyter*",
    "uv",
    "uvx",
    "pipx",
    "pip",
    "pip3*",
    "npx",
    "tsx",
    "ts-node",
    "bunx",
    // Shells and terminals
    "cmd",
    "conhost",
    "bash",
    "sh",
    "zsh",
    "dash",
    "fish",
    "ksh",
    "csh",
    "tcsh",
    "wsl",
    "wslhost",
    "wt",
    "windowsterminal",
    "terminal",
    "iterm*",
    "xterm",
    "konsole",
    "gnome-terminal*",
    "kgx",
    "xfce4-terminal",
    "alacritty",
    "ptyxis",
    "ghostty",
    "foot",
    "footclient",
    "blackbox*",
    "contour",
    "rio",
    "tabby",
    "hyper",
    "qterminal",
    "lxterminal",
    "mate-terminal",
    "sakura",
    "st",
    "urxvt*",
    "rxvt*",
    "terminology",
    "guake",
    "yakuake",
    "tilda",
    "cosmic-term",
    "cool-retro-term",
    "deepin-terminal",
    "warp*",
    "console",
    "kitty",
    "wezterm*",
    "tilix",
    "terminator",
    "termpaper",
    // Installers
    "msiexec",
    "appinstaller",
    "installer",
    "gdebi*",
    "apturl",
    "gnome-software",
    "plasma-discover",
    "discover",
    "packagekit*",
    "ubuntu-software",
    "snap-store",
    "flatpak",
    "appimagelauncher*",
    "software-center",
    // Remote access and sandboxes
    "mstsc",
    "msrdc",
    "windows app",
    "microsoft remote desktop",
    "remmina",
    "xfreerdp*",
    "wlfreerdp",
    "krdc",
    "vinagre",
    "gnome-connections",
    "vncviewer",
    "tigervnc*",
    "screen sharing",
    "putty",
    "winscp",
    "filezilla",
    "citrix*",
    "wfica32",
    "cdviewer",
    "selfservice",
    "vmconnect",
    "windowssandbox*",
    "teamviewer",
    "anydesk",
    "rustdesk",
    // Disk image mounters (Explorer mounts .iso and .vhd, and runs saved searches; links.rs lets it open a
    // .zip or .cab, as the folder it is)
    "diskimagemounter",
    "gnome-disk-image-mounter",
    "explorer",
    // Windows programs that run what they are given (web-links review, round 3)
    "presentationhost",
    "git-bash",
    "mintty",
    "cmstp",
    "msbuild",
    "installutil",
    "regasm",
    "regsvcs",
    "pcalua",
    "forfiles",
    "scriptrunner",
    "infdefaultinstall",
];

/// Whether `handler` runs code or connects somewhere (`CODE_RUNNERS`).
pub fn runs_code(handler: &Handler) -> bool {
    let name = handler.program.to_ascii_lowercase();
    let name = name.trim_end_matches(".exe").trim_end_matches(".app");
    CODE_RUNNERS
        .iter()
        .any(|entry| match entry.strip_suffix('*') {
            Some(stem) => name.starts_with(stem),
            None => name == *entry,
        })
}

/// Where a path lives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mount {
    /// Another machine's: refused without touching it.
    Remote,
    /// A local file system whose execute bits say nothing (FAT, exFAT, NTFS, WSL's drives).
    #[cfg_attr(windows, allow(dead_code))] // macOS's and Linux's
    Foreign,
    /// A local file system.
    Local,
}

/// A file system type's kind (Linux's mount table names, macOS's `f_fstypename`).
#[cfg_attr(windows, allow(dead_code))] // macOS's and Linux's; tested everywhere
pub fn mount_kind(fstype: &str, local_flag: Option<bool>) -> Mount {
    let t = fstype.to_ascii_lowercase();
    let remote = matches!(
        t.as_str(),
        "nfs"
            | "nfs4"
            | "cifs"
            | "smb3"
            | "smbfs"
            | "smb2"
            | "ncpfs"
            | "afs"
            | "ceph"
            | "glusterfs"
            | "davfs"
            | "afpfs"
            | "webdav"
            | "ftp"
            | "lustre"
            | "beegfs"
            | "9p.remote"
    ) || (t.starts_with("fuse.") && !matches!(t.as_str(), "fuse.portal"))
        || local_flag == Some(false);
    if remote {
        return Mount::Remote;
    }
    if matches!(
        t.as_str(),
        "vfat" | "msdos" | "fat" | "exfat" | "ntfs" | "ntfs3" | "fuseblk" | "9p" | "drvfs" | "v9fs"
    ) {
        return Mount::Foreign;
    }
    Mount::Local
}

/// The mount `path` (absolute) is on, from a mount table's lines (`/proc/self/mounts`: device, mount point,
/// type, ...; spaces in the mount point as `\040`): the longest mount point it is under.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // Linux's; tested everywhere
pub fn mount_in_table(table: &str, path: &Path) -> Option<String> {
    longest_mount(table, path, 2)
}

/// The `field`th word (0-based) of the mount table's line whose mount point (its second word) is the longest
/// `path` is under: the type (2) or the mount point itself (1).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn longest_mount(table: &str, path: &Path, field: usize) -> Option<String> {
    let path = path.to_string_lossy();
    let mut best: Option<(usize, String)> = None;
    for line in table.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        let (Some(point), Some(value)) = (parts.get(1), parts.get(field)) else {
            continue;
        };
        let point = point.replace("\\040", " ");
        let under = point == "/" || path == point || path.starts_with(&format!("{point}/"));
        if under && best.as_ref().is_none_or(|(len, _)| point.len() >= *len) {
            let value = if field == 1 {
                point.clone()
            } else {
                value.to_string()
            };
            best = Some((point.len(), value));
        }
    }
    best.map(|(_, value)| value)
}

/// The mount point `path` (absolute) is on, as a key: Linux's and macOS's mount point, Windows' drive or volume;
/// asked without touching it.
pub fn mount_key(path: &Path) -> String {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        let text = text
            .strip_prefix(r"\\?\")
            .unwrap_or(&text)
            .to_ascii_lowercase();
        if let Some(end) = text.find("}\\").filter(|_| text.starts_with("volume{")) {
            return text[..=end].to_string();
        }
        text.get(..2).unwrap_or("").to_string()
    }
    #[cfg(target_os = "linux")]
    {
        let table = std::fs::read_to_string("/proc/self/mounts").unwrap_or_default();
        mount_point_in_table(&table, path).unwrap_or_else(|| "/".into())
    }
    #[cfg(target_os = "macos")]
    {
        mac_mounts(path)
            .map(|(point, _)| point)
            .unwrap_or_else(|| "/".into())
    }
}

/// The mount point `path` is under, from a mount table (as `mount_in_table`).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // Linux's; tested everywhere
pub fn mount_point_in_table(table: &str, path: &Path) -> Option<String> {
    longest_mount(table, path, 1)
}

/// Where `path` lives, asked without touching it.
pub fn mount_of(path: &Path) -> Mount {
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Win32::Storage::FileSystem::GetDriveTypeW;
        let text = path.to_string_lossy();
        let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
        let bytes = text.as_bytes();
        // A drive (C:\), or a volume by its GUID (\\?\Volume{...}\, a local disk mounted in a folder).
        let root = if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
            format!("{}:\\", bytes[0] as char)
        } else if let Some(end) = text
            .find("}\\")
            .filter(|_| text.to_ascii_lowercase().starts_with("volume{"))
        {
            format!(r"\\?\{}", &text[..=end + 1])
        } else {
            return Mount::Remote;
        };
        // DRIVE_REMOTE: a mapped network drive; DRIVE_NO_ROOT_DIR: no such volume, taken as unknown.
        // SAFETY: the root is a live HSTRING.
        match unsafe { GetDriveTypeW(&HSTRING::from(root)) } {
            4 | 1 => Mount::Remote,
            _ => Mount::Local,
        }
    }
    #[cfg(target_os = "linux")]
    {
        let table = std::fs::read_to_string("/proc/self/mounts").unwrap_or_default();
        mount_in_table(&table, path).map_or(Mount::Local, |kind| mount_kind(&kind, None))
    }
    #[cfg(target_os = "macos")]
    {
        mac_mounts(path).map_or(Mount::Local, |(_, kind)| kind)
    }
}

/// macOS: the mount point `path` is under and its kind, from the mounts as last known, without asking any of
/// them (`getmntinfo` with MNT_NOWAIT): a dead share does not hang.
#[cfg(target_os = "macos")]
fn mac_mounts(path: &Path) -> Option<(String, Mount)> {
    let mut mounts: *mut libc::statfs = std::ptr::null_mut();
    // SAFETY: `mounts` is a valid out pointer; the system owns the returned array.
    let n = unsafe { libc::getmntinfo(&mut mounts, libc::MNT_NOWAIT) };
    if n <= 0 || mounts.is_null() {
        return None;
    }
    // SAFETY: getmntinfo returned `n` statfs entries at `mounts`.
    let all = unsafe { std::slice::from_raw_parts(mounts, n as usize) };
    let text = |chars: &[libc::c_char]| {
        let bytes: Vec<u8> = chars
            .iter()
            .take_while(|&&c| c != 0)
            .map(|&c| c as u8)
            .collect();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let path = path.to_string_lossy();
    let mut best: Option<(String, Mount)> = None;
    for m in all {
        let point = text(&m.f_mntonname);
        let under =
            point == "/" || path == point.as_str() || path.starts_with(&format!("{point}/"));
        if under && best.as_ref().is_none_or(|(p, _)| point.len() >= p.len()) {
            let local = m.f_flags & (libc::MNT_LOCAL as u32) != 0;
            let kind = mount_kind(&text(&m.f_fstypename), Some(local));
            best = Some((point, kind));
        }
    }
    best
}

/// The program a desktop entry's command runs, judged by `runs_code` (lower case): its first program, but for
/// the wrappers that start another (`env` and its settings, `flatpak run <app-id>`, `sh -c "exec X"`), X; and
/// for an interpreter given a script of its own (`python3 /usr/bin/meld`), the script. An interpreter given the
/// file itself (a field code), or code (`-c`), stays the interpreter.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // Linux's; tested everywhere
pub fn program_of_command(line: &str) -> String {
    let words = shell_words(line);
    program_of_words(&words, 0)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn program_of_words(words: &[String], depth: usize) -> String {
    let name = |w: &str| {
        Path::new(w)
            .file_name()
            .map(|f| f.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default()
    };
    let mut i = 0;
    // env and its settings, exec.
    while let Some(w) = words.get(i) {
        if name(w) == "exec" || (w.contains('=') && !w.starts_with('-')) {
            i += 1;
        } else if name(w) == "env" {
            i += 1;
            // env's options (those that take a value, with it) and settings.
            while let Some(a) = words.get(i) {
                if matches!(a.as_str(), "-u" | "--unset" | "-C" | "--chdir") {
                    i += 2;
                } else if a.starts_with('-') || a.contains('=') {
                    i += 1;
                } else {
                    break;
                }
            }
        } else {
            break;
        }
    }
    let Some(first) = words.get(i) else {
        return String::new();
    };
    let program = name(first);
    let rest = &words[i + 1..];
    // flatpak run [options] <app-id>: the app, by its id's last part (org.gnome.Evince: evince) and whole, or
    // the command it is told to run instead (--command=X, --command X).
    if program == "flatpak" && rest.first().is_some_and(|w| w == "run") {
        // flatpak run's options that take the next word as their value, in the two-word form.
        const VALUED: &[&str] = &[
            "--branch",
            "--arch",
            "--runtime",
            "--runtime-version",
            "--command",
            "--cwd",
            "--filesystem",
            "--socket",
            "--nosocket",
            "--device",
            "--nodevice",
            "--share",
            "--unshare",
            "--allow",
            "--disallow",
            "--env",
            "--unset-env",
            "--talk-name",
            "--own-name",
            "--system-talk-name",
            "--system-own-name",
            "--add-policy",
            "--remove-policy",
            "--persist",
            "--app-path",
            "--usr-path",
            "--instance-id-fd",
            "--parent-pid",
            "--commit",
            "--runtime-commit",
        ];
        let mut command: Option<String> = None;
        let mut id: Option<String> = None;
        let mut j = 1;
        while let Some(w) = rest.get(j) {
            if let Some(value) = w.strip_prefix("--command=") {
                command = Some(value.to_string());
                j += 1;
            } else if VALUED.contains(&w.as_str()) {
                if w == "--command" {
                    command = rest.get(j + 1).cloned();
                }
                j += 2;
            } else if w.starts_with('-') {
                j += 1;
            } else {
                id = Some(w.to_ascii_lowercase());
                break;
            }
        }
        if let Some(command) = command {
            return name(&command);
        }
        let Some(id) = id else {
            return program;
        };
        let last = id.rsplit('.').next().unwrap_or(&id).to_string();
        let judged = Handler {
            shown: String::new(),
            program: last.clone(),
            app: None,
        };
        let whole = Handler {
            shown: String::new(),
            program: id.clone(),
            app: None,
        };
        return if runs_code(&judged) || runs_code(&whole) {
            last
        } else {
            format!("flatpak:{id}")
        };
    }
    // sh -c "exec X ..." or sh -c "X ...": X, but only for one plain command; a script with anything more
    // (;, &, |, $(...), `...`, < or >, or several lines) stays the shell, which is refused.
    if matches!(program.as_str(), "sh" | "bash" | "dash" | "zsh")
        && rest.first().is_some_and(|w| w == "-c")
        && depth < 4
    {
        if let Some(script) = rest.get(1) {
            let plain =
                !script.contains([';', '&', '|', '`', '<', '>', '\n']) && !script.contains("$(");
            if !plain {
                return program;
            }
            let inner = program_of_words(&shell_words(script), depth + 1);
            return if inner.is_empty() { program } else { inner };
        }
        return program;
    }
    // An interpreter given a script of its own (an absolute path, not a field code or code): the script, which
    // is itself judged (ipython3, jupyter and the like run what they are given).
    let interpreter = Handler {
        shown: String::new(),
        program: program.clone(),
        app: None,
    };
    if runs_code(&interpreter) {
        if let Some(arg) = rest.first() {
            if arg.starts_with('/') && !arg.contains('%') {
                return name(arg);
            }
        }
    }
    program
}

/// A command line's words, as a shell would split them (quotes and backslashes; enough for desktop entries).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn shell_words(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut in_word = false;
    let mut quote: Option<char> = None;
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some('"'), '\\') => {
                if let Some(n) = chars.next() {
                    word.push(n);
                }
            }
            (Some(_), c) => word.push(c),
            (None, '"' | '\'') => {
                quote = Some(c);
                in_word = true;
            }
            (None, '\\') => {
                if let Some(n) = chars.next() {
                    word.push(n);
                    in_word = true;
                }
            }
            (None, c) if c.is_whitespace() => {
                if in_word {
                    words.push(std::mem::take(&mut word));
                    in_word = false;
                }
            }
            (None, c) => {
                word.push(c);
                in_word = true;
            }
        }
    }
    if in_word {
        words.push(word);
    }
    words
}

/// The program the system would open `path` with (a folder's too): None when none is set, or why it cannot
/// be told (Linux: a type guessed from the name with no certainty, which another opener could sniff otherwise).
pub fn handler_for(path: &Path, folder: bool) -> Result<Option<Handler>, &'static str> {
    #[cfg(windows)]
    {
        if folder {
            return Ok(Some(Handler {
                shown: "File Explorer".into(),
                program: "explorer (folder)".into(),
                app: None,
            }));
        }
        let Some(ext) = path.extension() else {
            return Ok(None);
        };
        Ok(win::associated(
            &format!(".{}", ext.to_string_lossy()),
            path,
        ))
    }
    #[cfg(target_os = "macos")]
    {
        Ok(mac::application_for(path, folder))
    }
    #[cfg(target_os = "linux")]
    {
        use gio::prelude::AppInfoExt;
        let kind = if folder {
            gio::glib::GString::from("inode/directory")
        } else {
            // By the name alone: nothing is read from the file.
            let (kind, uncertain) = gio::content_type_guess(Some(path), &[]);
            if uncertain {
                return Err("its type cannot be told from its name");
            }
            kind
        };
        let Some(app) = gio::AppInfo::default_for_type(&kind, false) else {
            return Ok(None);
        };
        let program = app
            .commandline()
            .map(|c| program_of_command(&c.to_string_lossy()))
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| {
                app.executable()
                    .file_name()
                    .map(|f| f.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default()
            });
        let program = if folder {
            format!("{program} (folder)")
        } else {
            program
        };
        Ok(Some(Handler {
            shown: app.display_name().to_string(),
            program,
            app: app.id().map(|id| id.to_string()),
        }))
    }
}

#[cfg(windows)]
mod win {
    use super::Handler;
    use std::path::Path;
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::UI::Shell::{
        AssocQueryStringW, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCF_NOTRUNCATE, ASSOCSTR,
        ASSOCSTR_EXECUTABLE, ASSOCSTR_FRIENDLYAPPNAME,
    };

    fn query(what: ASSOCSTR, ext: &str) -> Option<String> {
        let mut buf = vec![0u16; 2048];
        let mut len = buf.len() as u32;
        let ext = HSTRING::from(ext);
        let verb = HSTRING::from("open");
        // SAFETY: `len` is `buf`'s length in UTF-16 units; the strings are live HSTRINGs.
        let done = unsafe {
            AssocQueryStringW(
                ASSOCF_INIT_IGNOREUNKNOWN | ASSOCF_NOTRUNCATE,
                what,
                &ext,
                &verb,
                Some(PWSTR(buf.as_mut_ptr())),
                &mut len,
            )
        };
        if done.is_err() {
            return None;
        }
        let text =
            String::from_utf16_lossy(&buf[..(len as usize).saturating_sub(1).min(buf.len())]);
        let text = text.trim_end_matches('\0').trim().to_string();
        (!text.is_empty()).then_some(text)
    }

    /// The program Windows opens `ext` (with its dot) with. A file that is its own program (`%1`, as an
    /// .exe's association says) is named so, and refused.
    pub fn associated(ext: &str, path: &Path) -> Option<Handler> {
        let exe = query(ASSOCSTR_EXECUTABLE, ext)?;
        let program = if exe.contains("%1") || Path::new(&exe) == path {
            "cmd".to_string()
        } else {
            Path::new(&exe)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or(exe.clone())
        };
        let shown = query(ASSOCSTR_FRIENDLYAPPNAME, ext).unwrap_or_else(|| program.clone());
        Some(Handler {
            shown,
            program,
            app: None,
        })
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::Handler;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};
    use std::path::Path;

    /// The application LaunchServices opens `path` with (NSWorkspace's application for its URL).
    pub fn application_for(path: &Path, folder: bool) -> Option<Handler> {
        let text = NSString::from_str(&path.to_string_lossy());
        let url = NSURL::fileURLWithPath(&text);
        let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url)?;
        let app_path = app.path()?.to_string();
        let name = Path::new(&app_path)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        // The file is its own application (an app bundle): refused as one.
        if Path::new(&app_path) == path {
            return Some(Handler {
                shown: name,
                program: "installer".into(),
                app: None,
            });
        }
        let program = if folder {
            format!("{} (folder)", name.to_lowercase())
        } else {
            name.to_lowercase()
        };
        Some(Handler {
            shown: name,
            program,
            app: Some(app_path),
        })
    }

    /// Opens `file` with the application at `app` (the one judged): NSWorkspace, not `open`, which would
    /// choose again.
    pub fn open_with(file: &Path, app: &str) -> Result<(), String> {
        use objc2_app_kit::NSWorkspaceOpenConfiguration;
        use objc2_foundation::NSArray;
        let file = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
        let app = NSURL::fileURLWithPath(&NSString::from_str(app));
        let urls = NSArray::from_retained_slice(&[file]);
        NSWorkspace::sharedWorkspace()
            .openURLs_withApplicationAtURL_configuration_completionHandler(
                &urls,
                &app,
                &NSWorkspaceOpenConfiguration::configuration(),
                None,
            );
        Ok(())
    }
}

/// Opens `file` with the application judged for it (`Handler::app`): macOS's NSWorkspace with that bundle, or
/// Linux's GIO with that desktop entry, its environment as it was before an AppImage's start set it. Never
/// a second choice by `open` or `xdg-open`.
#[cfg(not(windows))]
pub fn open_with(file: &Path, app: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::open_with(file, app)
    }
    #[cfg(target_os = "linux")]
    {
        use gio::prelude::{AppInfoExt, AppLaunchContextExt};
        let info = gio::DesktopAppInfo::new(app).ok_or("its program is gone")?;
        let context = gio::AppLaunchContext::new();
        for (name, value) in crate::appimage::changes() {
            match value {
                Some(value) => context.setenv(name, value),
                None => context.unsetenv(name),
            }
        }
        info.launch(&[gio::File::for_path(file)], Some(&context))
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_s_program_is_the_one_its_wrappers_start() {
        for (line, program) in [
            ("evince %U", "evince"),
            ("/usr/bin/okular %U", "okular"),
            ("env GTK_THEME=x evince %U", "evince"),
            ("env -u FOO evince %U", "evince"),
            (
                "flatpak run --branch=stable --arch=x86_64 org.gnome.Evince @@u %U @@",
                "flatpak:org.gnome.evince",
            ),
            (
                "/usr/bin/flatpak run org.gnome.TextEditor %U",
                "flatpak:org.gnome.texteditor",
            ),
            ("flatpak run org.python.Python3 %f", "python3"),
            ("sh -c \"exec evince %U\"", "evince"),
            ("bash -c 'exec python3 %f'", "python3"),
            ("python3 /usr/bin/meld %F", "meld"),
            ("python3 %f", "python3"),
            ("python3 -c 'import x' %f", "python3"),
            ("sh %f", "sh"),
            // One plain command only through sh -c (M-b).
            ("sh -c 'cd /opt/x && ./run %f'", "sh"),
            ("sh -c 'evince %f; rm -rf ~'", "sh"),
            ("sh -c 'evince $(cat x) %f'", "sh"),
            ("sh -c 'evince %f > /dev/null'", "sh"),
            ("sh -c 'evince %f | cat'", "sh"),
            // flatpak run's own options (M-c).
            ("flatpak run --command=sh org.gnome.Evince %f", "sh"),
            ("flatpak run --command sh org.gnome.Evince %f", "sh"),
            (
                "flatpak run --branch stable --arch x86_64 org.gnome.Evince %U",
                "flatpak:org.gnome.evince",
            ),
            (
                "flatpak run --filesystem host org.gnome.Ptyxis %f",
                "ptyxis",
            ),
            ("flatpak run com.mitchellh.ghostty %f", "ghostty"),
            // A script that is a runner itself (M-a).
            ("python3 /usr/bin/ipython3 %f", "ipython3"),
            (
                "/usr/bin/python3 /usr/local/bin/jupyter-notebook %f",
                "jupyter-notebook",
            ),
            ("", ""),
        ] {
            assert_eq!(program_of_command(line), program, "{line}");
        }
        assert!(!runs_code(&h("flatpak:org.gnome.evince")));
        assert!(runs_code(&h("python3")));
        for runner in [
            "ipython3",
            "jupyter-lab",
            "uv",
            "uvx",
            "pipx",
            "npx",
            "tsx",
            "ts-node",
            "ptyxis",
            "ghostty",
            "foot",
            "blackbox",
            "qterminal",
            "mate-terminal",
            "lxterminal",
            "terminology",
            "guake",
            "yakuake",
            "urxvt",
            "rxvt-unicode",
            "cosmic-term",
            "cool-retro-term",
            "deepin-terminal",
            "kitty",
            "st",
        ] {
            assert!(runs_code(&h(runner)), "{runner}");
        }
        assert_eq!(
            program_of_command("sh -c 'exec evince %U'"),
            "evince",
            "one plain command is seen through"
        );
    }

    fn h(program: &str) -> Handler {
        Handler {
            shown: program.into(),
            program: program.into(),
            app: None,
        }
    }

    #[test]
    fn interpreters_shells_installers_and_remote_clients_run_code() {
        for p in [
            "py",
            "pyw",
            "python",
            "python3.12",
            "pythonw",
            "Python Launcher",
            "wscript",
            "cscript",
            "mshta",
            "powershell",
            "PowerShell_ISE",
            "pwsh",
            "cmd",
            "bash",
            "java",
            "javaw",
            "javaws",
            "rundll32",
            "msiexec",
            "mstsc",
            "AutoHotkey64",
            "AutoIt3",
            "perl",
            "ruby",
            "wish86",
            "tclsh",
            "wsl",
            "WindowsSandbox",
            "Terminal",
            "Script Editor",
            "Automator",
            "Shortcuts",
            "Installer",
            "DiskImageMounter",
            "remmina",
            "xfreerdp3",
            "gnome-disk-image-mounter",
            "explorer",
            "Microsoft Remote Desktop",
            "wine64",
            "gnome-terminal-server",
            "Python.exe",
            "Terminal.app",
        ] {
            assert!(runs_code(&h(p)), "{p}");
        }
    }

    #[test]
    fn document_handlers_do_not() {
        for p in [
            "notepad",
            "WINWORD",
            "Acrobat",
            "AcroRd32",
            "Preview",
            "TextEdit",
            "evince",
            "okular",
            "gedit",
            "gnome-text-editor",
            "code",
            "Code",
            "libreoffice",
            "soffice",
            "eog",
            "vlc",
            "mspaint",
            "Photos",
            "explorer (folder)",
            "nautilus (folder)",
            "finder (folder)",
        ] {
            assert!(!runs_code(&h(p)), "{p}");
        }
    }

    #[test]
    fn network_file_systems_are_remote_and_windows_formats_foreign() {
        for t in [
            "nfs",
            "nfs4",
            "cifs",
            "smb3",
            "smbfs",
            "fuse.sshfs",
            "fuse.gvfsd-fuse",
            "fuse.rclone",
            "davfs",
        ] {
            assert_eq!(mount_kind(t, None), Mount::Remote, "{t}");
        }
        assert_eq!(mount_kind("apfs", Some(false)), Mount::Remote);
        for t in [
            "vfat", "exfat", "ntfs", "ntfs3", "fuseblk", "msdos", "9p", "drvfs",
        ] {
            assert_eq!(mount_kind(t, Some(true)), Mount::Foreign, "{t}");
        }
        for t in ["ext4", "btrfs", "xfs", "apfs", "tmpfs", "overlay"] {
            assert_eq!(mount_kind(t, Some(true)), Mount::Local, "{t}");
        }
    }

    #[test]
    fn a_path_s_mount_is_the_longest_mount_point_it_is_under() {
        let table = "/dev/sda1 / ext4 rw 0 0\n\
                     server:/x /mnt/nfs nfs4 rw 0 0\n\
                     //host/share /mnt/my\\040share cifs rw 0 0\n\
                     sshfs#me@host: /home/me/remote fuse.sshfs rw 0 0\n\
                     /dev/sdb1 /media/stick vfat rw 0 0\n";
        let kind = |p: &str| mount_in_table(table, Path::new(p));
        assert_eq!(kind("/home/me/notes.txt").as_deref(), Some("ext4"));
        assert_eq!(kind("/mnt/nfs/a/b.pdf").as_deref(), Some("nfs4"));
        assert_eq!(kind("/mnt/nfsx/b.pdf").as_deref(), Some("ext4"));
        assert_eq!(kind("/mnt/my share/b.pdf").as_deref(), Some("cifs"));
        assert_eq!(kind("/home/me/remote/x").as_deref(), Some("fuse.sshfs"));
        assert_eq!(kind("/media/stick/doc.pdf").as_deref(), Some("vfat"));
        // The mount point, the key a stuck judgment is kept under.
        let point = |p: &str| mount_point_in_table(table, Path::new(p));
        assert_eq!(point("/mnt/nfs/a/b.pdf").as_deref(), Some("/mnt/nfs"));
        assert_eq!(
            point("/mnt/my share/b.pdf").as_deref(),
            Some("/mnt/my share")
        );
        assert_eq!(point("/home/me/notes.txt").as_deref(), Some("/"));
    }
}
