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
//! mounter, a Java launcher) refuses the link; the extension list (links.rs `PROGRAM_EXTENSIONS`) decides only
//! when no handler is found.

use std::path::Path;

/// The program the system would open a file with: its name as shown, and the program's own name (its file,
/// lower case, without `.exe` or `.app`), which `runs_code` judges.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handler {
    pub shown: String,
    pub program: String,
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
    // Disk image mounters (Explorer mounts .iso and .vhd, and opens .zip and saved searches)
    "diskimagemounter",
    "gnome-disk-image-mounter",
    "explorer",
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
    let path = path.to_string_lossy();
    let mut best: Option<(usize, String)> = None;
    for line in table.lines() {
        let mut parts = line.split_whitespace();
        let (Some(_), Some(point), Some(kind)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let point = point.replace("\\040", " ");
        let under = point == "/" || path == point || path.starts_with(&format!("{point}/"));
        if under && best.as_ref().is_none_or(|(len, _)| point.len() >= *len) {
            best = Some((point.len(), kind.to_string()));
        }
    }
    best.map(|(_, kind)| kind)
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
        if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
            let root = HSTRING::from(format!("{}:\\", bytes[0] as char));
            // DRIVE_REMOTE: a mapped network drive.
            if unsafe { GetDriveTypeW(&root) } == 4 {
                return Mount::Remote;
            }
            return Mount::Local;
        }
        Mount::Remote
    }
    #[cfg(target_os = "linux")]
    {
        let table = std::fs::read_to_string("/proc/self/mounts").unwrap_or_default();
        mount_in_table(&table, path).map_or(Mount::Local, |kind| mount_kind(&kind, None))
    }
    #[cfg(target_os = "macos")]
    {
        // The mounts as last known, without asking any of them (MNT_NOWAIT): a dead share does not hang.
        let mut mounts: *mut libc::statfs = std::ptr::null_mut();
        let n = unsafe { libc::getmntinfo(&mut mounts, libc::MNT_NOWAIT) };
        if n <= 0 || mounts.is_null() {
            return Mount::Local;
        }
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
        let mut best: Option<(usize, Mount)> = None;
        for m in all {
            let point = text(&m.f_mntonname);
            let under =
                point == "/" || path == point.as_str() || path.starts_with(&format!("{point}/"));
            if under && best.as_ref().is_none_or(|(len, _)| point.len() >= *len) {
                let local = m.f_flags & (libc::MNT_LOCAL as u32) != 0;
                best = Some((point.len(), mount_kind(&text(&m.f_fstypename), Some(local))));
            }
        }
        best.map_or(Mount::Local, |(_, kind)| kind)
    }
}

/// The program the system would open `path` with (a folder's too), when one is found.
pub fn handler_for(path: &Path, folder: bool) -> Option<Handler> {
    #[cfg(windows)]
    {
        if folder {
            return Some(Handler {
                shown: "File Explorer".into(),
                program: "explorer (folder)".into(),
            });
        }
        let ext = path.extension()?.to_string_lossy().into_owned();
        win::associated(&format!(".{ext}"), path)
    }
    #[cfg(target_os = "macos")]
    {
        mac::application_for(path, folder)
    }
    #[cfg(target_os = "linux")]
    {
        use gio::prelude::AppInfoExt;
        let kind = if folder {
            gio::glib::GString::from("inode/directory")
        } else {
            // By the name alone: nothing is read from the file.
            gio::content_type_guess(Some(path), &[]).0
        };
        let app = gio::AppInfo::default_for_type(&kind, false)?;
        // The command's program: its first word (a desktop entry's Exec may start with env or a wrapper).
        let program = app
            .commandline()
            .and_then(|c| {
                let line = c.to_string_lossy().into_owned();
                line.split_whitespace()
                    .find(|w| !w.contains('=') && *w != "env")
                    .map(|w| {
                        Path::new(w)
                            .file_name()
                            .map(|f| f.to_string_lossy().into_owned())
                            .unwrap_or_default()
                    })
            })
            .unwrap_or_else(|| {
                app.executable()
                    .file_name()
                    .map(|f| f.to_string_lossy().into_owned())
                    .unwrap_or_default()
            });
        let program = if folder {
            format!("{program} (folder)")
        } else {
            program
        };
        Some(Handler {
            shown: app.display_name().to_string(),
            program,
        })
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
        Some(Handler { shown, program })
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
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(program: &str) -> Handler {
        Handler {
            shown: program.into(),
            program: program.into(),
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
    }
}
