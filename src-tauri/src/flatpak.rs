//! Linux: Termpaper as a Flatpak (packaging/flatpak). Its panes run the user's own shells on the host,
//! outside the sandbox, through `flatpak-spawn --host` (the manifest's `--talk-name=org.freedesktop.Flatpak`):
//! a pane's command becomes `flatpak-spawn --host --watch-bus --directory=<its folder> --env=<each
//! variable Termpaper sets for it> <command>` (`host_argv`). The pane's terminal is flatpak-spawn's, which
//! hands it on, so the host shell has it as its own controlling terminal: job control, resizing and
//! hang-up work as in any pane. `--watch-bus` ends the host's processes when Termpaper ends.
//!
//! The host's shells are found where the sandbox sees the host's system (`host_has`: `/run/host`, which
//! the manifest's `--filesystem=host` gives), and the channel and the shells' startup files are kept in the
//! folder the app's instances share with each other and with the host (`shared_runtime_dir`), so a second
//! launch reaches the running app and the host's shells read the files at the same path.

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Where Flatpak says the sandbox's app is: only inside a Flatpak sandbox.
const INFO: &str = "/.flatpak-info";

/// Where `--filesystem=host` shows the host's own `/usr` and `/etc` (the sandbox's are the runtime's).
const HOST: &str = "/run/host";

/// Whether this run is in a Flatpak sandbox (checked once).
pub fn sandboxed() -> bool {
    static SANDBOXED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SANDBOXED.get_or_init(|| cfg!(target_os = "linux") && Path::new(INFO).is_file())
}

/// The arguments that run a pane's `argv` on the host: in `cwd` (else `home`), with the variables
/// Termpaper sets for it (`env`); the host's session gives it the rest of its environment, as for any
/// program the user starts.
pub fn host_argv(
    argv: &[OsString],
    cwd: Option<&OsStr>,
    home: Option<&OsStr>,
    env: &[(&str, &str)],
) -> Vec<OsString> {
    let mut out: Vec<OsString> = vec![
        "flatpak-spawn".into(),
        "--host".into(),
        "--watch-bus".into(),
    ];
    if let Some(dir) = cwd.or(home).filter(|d| !d.is_empty()) {
        let mut arg = OsString::from("--directory=");
        arg.push(dir);
        out.push(arg);
    }
    for (key, value) in env {
        // flatpak-spawn reads `--env=NAME=VALUE` up to the first `=`: a name with one cannot be passed.
        if key.is_empty() || key.contains('=') {
            continue;
        }
        out.push(format!("--env={key}={value}").into());
    }
    out.extend(argv.iter().cloned());
    out
}

/// A pane's command as the sandbox runs it (`host_argv`).
pub fn host_command(cmd: &portable_pty::CommandBuilder) -> portable_pty::CommandBuilder {
    let env: Vec<(&str, &str)> = cmd.iter_extra_env_as_str().collect();
    let home = std::env::var_os("HOME");
    let argv = host_argv(
        cmd.get_argv(),
        cmd.get_cwd().map(|d| d.as_os_str()),
        home.as_deref(),
        &env,
    );
    let mut out = portable_pty::CommandBuilder::from_argv(argv);
    if let Some(dir) = cmd.get_cwd() {
        // flatpak-spawn itself starts where the pane would (a folder both sides see).
        if Path::new(dir).is_dir() {
            out.cwd(dir);
        }
    }
    out
}

/// Where the sandbox sees the host's file `path` (an absolute path on the host): the host's `/usr`,
/// `/bin`, `/lib` and `/etc` are under `/run/host`; other folders (`/home`, `/opt`) are at their own path.
pub fn host_view(path: &Path) -> Vec<PathBuf> {
    let Ok(rest) = path.strip_prefix("/") else {
        return Vec::new();
    };
    let top = rest.components().next().map(|c| c.as_os_str().to_owned());
    match top.as_ref().and_then(|t| t.to_str()) {
        Some("usr") | Some("etc") => vec![Path::new(HOST).join(rest)],
        // A merged /usr: the host's /bin/zsh is its /usr/bin/zsh.
        Some("bin") | Some("sbin") | Some("lib") | Some("lib64") => vec![
            Path::new(HOST).join(rest),
            Path::new(HOST).join("usr").join(rest),
        ],
        Some("app") | Some("run") | Some("proc") | Some("dev") | Some("sys") => Vec::new(),
        Some(_) => vec![path.to_path_buf()],
        None => Vec::new(),
    }
}

/// Whether the host has the file `path` (a shell offered in the menu).
pub fn host_has(path: &Path) -> bool {
    host_view(path).iter().any(|p| p.exists())
}

/// The login shell of user `uid` in a passwd file's `text` (the host's, `/run/host/etc/passwd`): its last
/// field, an absolute path. The sandbox's own passwd and `SHELL` say `/bin/sh` for everyone.
pub fn login_shell(text: &str, uid: u32) -> Option<String> {
    text.lines().find_map(|line| {
        let fields: Vec<&str> = line.split(':').collect();
        let shell = *fields.get(6)?;
        (fields.len() == 7 && fields[2].parse::<u32>().ok()? == uid && shell.starts_with('/'))
            .then(|| shell.to_string())
    })
}

/// The user's login shell on the host, when the host has it (`host_has`).
#[cfg(unix)]
pub fn host_login_shell() -> Option<String> {
    let text = std::fs::read_to_string(Path::new(HOST).join("etc/passwd")).ok()?;
    let shell = login_shell(&text, unsafe { libc::getuid() })?;
    host_has(Path::new(&shell)).then_some(shell)
}

/// The folder the app's instances share with each other and with the host, at the same path:
/// `$XDG_RUNTIME_DIR/app/$FLATPAK_ID` (each instance's own `$XDG_RUNTIME_DIR` is apart).
pub fn shared_runtime_dir(xdg: Option<&OsStr>, id: Option<&OsStr>) -> Option<PathBuf> {
    let xdg = PathBuf::from(xdg?);
    let id = id?.to_str()?;
    let plain = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    (xdg.is_absolute() && plain).then(|| xdg.join("app").join(id))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(v: &[OsString]) -> Vec<String> {
        v.iter().map(|s| s.to_string_lossy().into_owned()).collect()
    }

    // Unix paths: absolute only off Windows.
    #[cfg(unix)]
    #[test]
    fn a_pane_runs_on_the_host_with_its_folder_and_variables() {
        let argv: Vec<OsString> = vec!["/bin/bash".into(), "-l".into()];
        let got = host_argv(
            &argv,
            Some(OsStr::new("/home/u/src")),
            Some(OsStr::new("/home/u")),
            &[
                ("TERM", "xterm-256color"),
                ("PROMPT_COMMAND", "a=b; echo"),
                ("A=B", "x"),
            ],
        );
        assert_eq!(
            strings(&got),
            [
                "flatpak-spawn",
                "--host",
                "--watch-bus",
                "--directory=/home/u/src",
                "--env=TERM=xterm-256color",
                "--env=PROMPT_COMMAND=a=b; echo",
                "/bin/bash",
                "-l"
            ]
        );
        // No folder of its own: the home folder.
        let got = host_argv(&argv, None, Some(OsStr::new("/home/u")), &[]);
        assert_eq!(strings(&got)[3], "--directory=/home/u");
        let got = host_argv(&argv, None, None, &[]);
        assert_eq!(strings(&got)[3], "/bin/bash");
    }

    #[test]
    fn the_users_shell_is_the_hosts_login_shell() {
        let passwd = "root:x:0:0:root:/root:/bin/bash\n\
                      daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin\n\
                      sean:x:1000:1000:Sean,,,:/home/sean:/usr/bin/zsh\n\
                      odd:x:1001:1001::/home/odd:\n\
                      broken line\n";
        assert_eq!(login_shell(passwd, 1000).as_deref(), Some("/usr/bin/zsh"));
        assert_eq!(login_shell(passwd, 0).as_deref(), Some("/bin/bash"));
        // No shell, no such user.
        assert_eq!(login_shell(passwd, 1001), None);
        assert_eq!(login_shell(passwd, 4242), None);
    }

    // Unix paths: absolute only off Windows.
    #[cfg(unix)]
    #[test]
    fn the_hosts_system_is_seen_under_run_host() {
        let view = |p: &str| {
            host_view(Path::new(p))
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(view("/usr/bin/fish"), ["/run/host/usr/bin/fish"]);
        assert_eq!(
            view("/bin/zsh"),
            ["/run/host/bin/zsh", "/run/host/usr/bin/zsh"]
        );
        assert_eq!(view("/home/u/.local/bin/nu"), ["/home/u/.local/bin/nu"]);
        assert!(view("/app/bin/termpaper").is_empty());
        assert!(view("relative").is_empty());
    }

    // Unix paths: absolute only off Windows.
    #[cfg(unix)]
    #[test]
    fn the_instances_share_the_apps_runtime_folder() {
        assert_eq!(
            shared_runtime_dir(
                Some(OsStr::new("/run/user/1000")),
                Some(OsStr::new("com.termpaper.app"))
            ),
            Some(PathBuf::from("/run/user/1000/app/com.termpaper.app"))
        );
        assert_eq!(
            shared_runtime_dir(None, Some(OsStr::new("com.termpaper.app"))),
            None
        );
        assert_eq!(
            shared_runtime_dir(Some(OsStr::new("/run/user/1000")), None),
            None
        );
        assert_eq!(
            shared_runtime_dir(Some(OsStr::new("relative")), Some(OsStr::new("a"))),
            None
        );
        assert_eq!(
            shared_runtime_dir(Some(OsStr::new("/run/user/1000")), Some(OsStr::new("../x"))),
            None
        );
    }
}
