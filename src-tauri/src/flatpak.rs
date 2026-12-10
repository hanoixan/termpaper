//! Linux: Termpaper as a Flatpak (src-tauri/linux/flatpak). Its panes run the user's own shells on the
//! host, outside the sandbox, through `flatpak-spawn --host` (the manifest's
//! `--talk-name=org.freedesktop.Flatpak`). A pane's command becomes `flatpak-spawn --host --watch-bus
//! --directory=<its folder> /bin/sh -c PANE_SCRIPT <pid file> <variables file> <command>` (`host_argv`):
//! the host's `sh` notes its process id (the shell's, which it becomes), reads the variables Termpaper sets
//! for the pane from a file of the user's alone (`env_file_text`: never on a command line other users can
//! read), and becomes the command. The pane's terminal is handed on to the host shell, as its
//! controlling terminal (never flatpak-spawn's in the sandbox): job control, resizing and hang-up work as
//! in any pane.
//! `--watch-bus` ends the host's processes when Termpaper ends.
//!
//! The host's processes are in another process namespace, which the sandbox cannot see: the terminal's
//! foreground group reads as none, and the shell has no children here. So one host `sh` of Termpaper's
//! (`WATCH_SCRIPT`, started with a pane and again whenever it has gone) reads each pane's shell's
//! foreground group and child programs from the host's /proc into a state file beside its pid file,
//! five times a second while they change and once a second after, touching a heartbeat file each look,
//! and ends a few seconds after the last pane has gone. The busy check before a window closes reads
//! that state (`HostPane::state`), none when the heartbeat is stale. The handshake scopes' lapse on a
//! new foreground program (RFC 6.6) does not use it: it would see a program up to a second late, after
//! the program's first output had opened its scope. So in the Flatpak a pane's handshake scopes do not
//! lapse on a new foreground program, only when their heartbeats stop (pty.rs `foreground`).
//!
//! The host's shells are found where the sandbox sees the host's system (`host_has`: `/run/host`, which
//! the manifest's `--filesystem=host` gives), and the channel, the shells' startup files and the panes'
//! files are kept in the folder the app's instances share with each other and with the host
//! (`shared_runtime_dir`), so a second launch reaches the running app and the host reads them at the same
//! path.

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Where Flatpak says the sandbox's app is: only inside a Flatpak sandbox.
const INFO: &str = "/.flatpak-info";

/// Where `--filesystem=host` shows the host's own `/usr` and `/etc` (the sandbox's are the runtime's).
const HOST: &str = "/run/host";

/// What the host's `sh` runs for a pane: `$1` the pid file, `$2` the variables file, then the command.
/// (`sh -c` makes its first argument after the script `$0`: `host_argv` gives it `PANE_ARG0` there.)
/// It goes no further unless both files are the panes' own (`<panes>/<key>.pid`, `.env`).
pub const PANE_SCRIPT: &str = "case \"$1:$2\" in */panes/*.pid:*/panes/*.env) ;; \
     *) echo \"termpaper-pane: not a pane's files: $1 $2\" >&2; exit 125 ;; esac; \
     echo \"$$\" > \"$1.part\" && mv -f \"$1.part\" \"$1\"; \
     . \"$2\"; rm -f \"$2\"; shift 2; exec \"$@\"";

/// `$0` of the host's `sh` running `PANE_SCRIPT` (its name in the host's process list until it execs).
pub const PANE_ARG0: &str = "termpaper-pane";

/// The host's watcher (`$1` the panes' folder): for each `<pane>.pid`, the shell's foreground group and
/// child programs into `<pane>.state` ("<pid> <foreground group>", then one program per line; "gone"),
/// written when they change; `ALIVE` touched at each look. Builtins only but `sleep`: five looks a second
/// while something changed in the last two seconds, one a second after; it ends when the folder has had
/// no pane for ten looks, or when the folder goes.
pub const WATCH_SCRIPT: &str = r#"dir=$1
quiet=0
empty=0
while [ -d "$dir" ]; do
  : > "$dir/.alive"
  panes=0
  changed=0
  for f in "$dir"/*.pid; do
    [ -f "$f" ] || continue
    panes=1
    read -r pid < "$f" || continue
    key=${f##*/}; key=${key%.pid}
    case $key in *[!A-Za-z0-9_]*) continue ;; esac
    new=gone
    if read -r stat < "/proc/$pid/stat" 2> /dev/null; then
      set -- ${stat##*) }
      new="$pid $6"
      # The kernel ends this file with no newline: read says no, the line read all the same.
      kids=
      if { read -r kids || [ -n "$kids" ]; } < "/proc/$pid/task/$pid/children" 2> /dev/null; then
        for c in $kids; do
          if read -r name < "/proc/$c/comm" 2> /dev/null; then new="$new
$name"; fi
        done
      fi
    fi
    eval "old=\${seen_$key-}"
    if [ "$new" != "$old" ]; then
      printf '%s\n' "$new" > "$dir/$key.state.part" && mv -f "$dir/$key.state.part" "$dir/$key.state"
      eval "seen_$key=\$new"
      changed=1
    fi
  done
  if [ "$panes" = 0 ]; then
    empty=$((empty + 1))
    if [ "$empty" -ge 10 ]; then rm -f "$dir/.alive"; exit 0; fi
  else
    empty=0
  fi
  if [ "$changed" = 1 ]; then quiet=0; else quiet=$((quiet + 1)); fi
  if [ "$quiet" -lt 10 ]; then sleep 0.2; else sleep 1; fi
done
"#;

/// The watcher's heartbeat in the panes' folder, touched at each look.
pub const ALIVE: &str = ".alive";

/// How old the heartbeat may be before the watcher is taken for gone (its slowest look is a second).
pub const ALIVE_FOR: std::time::Duration = std::time::Duration::from_secs(5);

/// Whether a heartbeat last touched at `touched` is fresh at `now`.
pub fn alive(touched: Option<std::time::SystemTime>, now: std::time::SystemTime) -> bool {
    touched.is_some_and(|t| now.duration_since(t).map_or(true, |age| age <= ALIVE_FOR))
}

/// Whether this run is in a Flatpak sandbox (checked once).
pub fn sandboxed() -> bool {
    static SANDBOXED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SANDBOXED.get_or_init(|| cfg!(target_os = "linux") && Path::new(INFO).is_file())
}

/// The arguments that run a pane's `argv` on the host (`PANE_SCRIPT`): in `cwd` (else `home`), its pid
/// noted in `pid_file`, its variables read from `env_file`; the host's session gives it the rest of its
/// environment, as for any program the user starts.
pub fn host_argv(
    argv: &[OsString],
    cwd: Option<&OsStr>,
    home: Option<&OsStr>,
    pid_file: &Path,
    env_file: &Path,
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
    out.extend([
        "/bin/sh".into(),
        "-c".into(),
        PANE_SCRIPT.into(),
        PANE_ARG0.into(),
        pid_file.as_os_str().to_owned(),
        env_file.as_os_str().to_owned(),
    ]);
    out.extend(argv.iter().cloned());
    out
}

/// The variables file `PANE_SCRIPT` reads: `export NAME='value'` for each one whose name a shell takes.
pub fn env_file_text(env: &[(&str, &str)]) -> String {
    let mut out = String::new();
    for (key, value) in env {
        let name_ok = key
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !name_ok {
            continue;
        }
        out.push_str(&format!(
            "export {key}='{}'\n",
            value.replace('\'', r"'\''")
        ));
    }
    out
}

/// A pane's host shell as the sandbox knows it: its files in the panes' folder, removed with it.
#[derive(Debug)]
pub struct HostPane {
    dir: PathBuf,
    key: String,
}

/// What the watcher last saw of a pane's host shell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostState {
    /// The shell's process id on the host.
    pub pid: u32,
    /// Its terminal's foreground process group on the host (0 or less: none).
    pub foreground: i32,
    /// Its child programs, by name.
    pub children: Vec<String>,
}

/// A state file's text (`WATCH_SCRIPT`), if it describes a running shell.
pub fn parse_state(text: &str) -> Option<HostState> {
    let mut lines = text.lines();
    let mut first = lines.next()?.split_whitespace();
    let pid = first.next()?.parse().ok()?;
    let foreground = first.next()?.parse().ok()?;
    Some(HostState {
        pid,
        foreground,
        children: lines
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect(),
    })
}

impl HostPane {
    pub fn pid_file(&self) -> PathBuf {
        self.dir.join(format!("{}.pid", self.key))
    }
    pub fn env_file(&self) -> PathBuf {
        self.dir.join(format!("{}.env", self.key))
    }
    fn state_file(&self) -> PathBuf {
        self.dir.join(format!("{}.state", self.key))
    }
    /// What the watcher last saw; None before it has, once the shell has gone, or while the watcher is
    /// gone (its heartbeat stale: it is started again).
    pub fn state(&self) -> Option<HostState> {
        let touched = std::fs::metadata(self.dir.join(ALIVE))
            .and_then(|m| m.modified())
            .ok();
        if !alive(touched, std::time::SystemTime::now()) {
            #[cfg(unix)]
            watch(&self.dir);
            return None;
        }
        parse_state(&std::fs::read_to_string(self.state_file()).ok()?)
    }
}

impl Drop for HostPane {
    fn drop(&mut self) {
        for file in [self.pid_file(), self.env_file(), self.state_file()] {
            let _ = std::fs::remove_file(file);
        }
    }
}

/// The host's watcher on the panes' folder `dir`, started when none runs: at the first pane, after it
/// ended (no panes for a while), or when it died (said in the log).
#[cfg(unix)]
fn watch(dir: &Path) {
    static WATCHER: std::sync::Mutex<Option<std::process::Child>> = std::sync::Mutex::new(None);
    let mut watcher = WATCHER.lock().unwrap_or_else(crate::applog::recovered);
    if let Some(child) = watcher.as_mut() {
        match child.try_wait() {
            Ok(None) => return,
            Ok(Some(status)) if status.success() => {}
            Ok(Some(status)) => crate::applog::warn(&format!(
                "flatpak: the host's watcher of the panes ended ({status}): started again"
            )),
            Err(e) => crate::applog::warn(&format!(
                "flatpak: the host's watcher of the panes is not known ({e}): started again"
            )),
        }
    }
    let started = std::process::Command::new("flatpak-spawn")
        .args([
            "--host",
            "--watch-bus",
            "/bin/sh",
            "-c",
            WATCH_SCRIPT,
            "termpaper-watch",
        ])
        .arg(dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    *watcher = match started {
        Ok(child) => Some(child),
        Err(e) => {
            crate::applog::warn(&format!(
                "flatpak: the host's watcher of the panes did not start: {e}"
            ));
            None
        }
    };
}

/// The panes' folder (private, in the shared runtime folder), with the host's watcher on it.
#[cfg(unix)]
fn panes_dir() -> std::io::Result<PathBuf> {
    let dir = crate::spawn::channel::runtime_dir()?.join("panes");
    crate::spawn::channel::private_dir(&dir)?;
    watch(&dir);
    Ok(dir)
}

/// A pane's command as the sandbox runs it (`host_argv`), and its host shell's files.
#[cfg(unix)]
pub fn host_command(
    cmd: &portable_pty::CommandBuilder,
) -> std::io::Result<(portable_pty::CommandBuilder, HostPane)> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    static PANES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let pane = HostPane {
        dir: panes_dir()?,
        key: format!(
            "p{}_{}",
            std::process::id(),
            PANES.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ),
    };
    let env: Vec<(&str, &str)> = cmd.iter_extra_env_as_str().collect();
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(pane.env_file())?
        .write_all(env_file_text(&env).as_bytes())?;
    let home = std::env::var_os("HOME");
    let argv = host_argv(
        cmd.get_argv(),
        cmd.get_cwd().map(|d| d.as_os_str()),
        home.as_deref(),
        &pane.pid_file(),
        &pane.env_file(),
    );
    let mut out = portable_pty::CommandBuilder::from_argv(argv);
    // The terminal is the host shell's to have as its controlling terminal (flatpak-session-helper
    // makes it so): never flatpak-spawn's, here. A terminal can be one session's alone, so a sandbox
    // that took it left the host shell with none: no job control, no foreground group, no Ctrl+C.
    out.set_controlling_tty(false);
    if let Some(dir) = cmd.get_cwd() {
        // flatpak-spawn itself starts where the pane would (a folder both sides see).
        if Path::new(dir).is_dir() {
            out.cwd(dir);
        }
    }
    Ok((out, pane))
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

/// The user's login shell on the host, when the host has it (`host_has`): from its /etc/passwd, else (a
/// user of LDAP, SSSD, systemd-homed) from its own `getent passwd`, asked on the host.
#[cfg(unix)]
pub fn host_login_shell() -> Option<String> {
    // SAFETY: getuid has no preconditions and cannot fail.
    let uid = unsafe { libc::getuid() };
    let from_file = std::fs::read_to_string(Path::new(HOST).join("etc/passwd"))
        .ok()
        .and_then(|text| login_shell(&text, uid));
    let shell = from_file.or_else(|| {
        let out = std::process::Command::new("flatpak-spawn")
            .args(["--host", "getent", "passwd", &uid.to_string()])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        login_shell(&String::from_utf8_lossy(&out.stdout), uid)
    })?;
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
    fn a_pane_runs_on_the_host_in_its_folder_its_variables_never_on_the_command_line() {
        let argv: Vec<OsString> = vec!["/bin/bash".into(), "-l".into()];
        let (pid, env) = (
            Path::new("/r/panes/p1_0.pid"),
            Path::new("/r/panes/p1_0.env"),
        );
        let got = host_argv(
            &argv,
            Some(OsStr::new("/home/u/src")),
            Some(OsStr::new("/home/u")),
            pid,
            env,
        );
        assert_eq!(
            strings(&got),
            [
                "flatpak-spawn",
                "--host",
                "--watch-bus",
                "--directory=/home/u/src",
                "/bin/sh",
                "-c",
                PANE_SCRIPT,
                PANE_ARG0,
                "/r/panes/p1_0.pid",
                "/r/panes/p1_0.env",
                "/bin/bash",
                "-l"
            ]
        );
        // No folder of its own: the home folder.
        let got = host_argv(&argv, None, Some(OsStr::new("/home/u")), pid, env);
        assert_eq!(strings(&got)[3], "--directory=/home/u");
        let got = host_argv(&argv, None, None, pid, env);
        assert_eq!(strings(&got)[3], "/bin/sh");
        let text = env_file_text(&[
            ("TERM", "xterm-256color"),
            ("PROMPT_COMMAND", "a='b'; echo $x"),
            ("A=B", "x"),
            ("1X", "y"),
        ]);
        assert_eq!(
            text,
            "export TERM='xterm-256color'\nexport PROMPT_COMMAND='a='\\''b'\\''; echo $x'\n"
        );
    }

    /// What `look` finds, looked for every 50 ms: the test waits for the real condition, not a time. A
    /// minute without it (far past any machine's slowness) fails, saying what was waited for.
    #[cfg(target_os = "linux")]
    fn until<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        loop {
            if let Some(found) = look() {
                return found;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "a minute without {what}"
            );
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    /// The host's side, run here as the host would: the pane's sh notes its pid, takes its variables and
    /// removes their file; the watcher reports its foreground group and children, and "gone" after.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_host_side_notes_the_pane_and_the_watcher_sees_its_programs() {
        let root =
            std::env::temp_dir().join(format!("termpaper-flatpak-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("panes");
        std::fs::create_dir_all(&dir).unwrap();
        let (pid_file, env_file) = (dir.join("p1_0.pid"), dir.join("p1_0.env"));
        std::fs::write(&env_file, env_file_text(&[("TP_TEST", "it's here")])).unwrap();
        // The very arguments flatpak-spawn is given, run as the host runs them: from the program on.
        let argv: Vec<OsString> =
            vec!["/bin/sh".into(), "-c".into(), "echo \"$$:$TP_TEST\"".into()];
        let line = host_argv(&argv, None, None, &pid_file, &env_file);
        let from = line.iter().position(|a| a == "/bin/sh").unwrap();
        let out = std::process::Command::new(&line[from])
            .args(&line[from + 1..])
            .output()
            .unwrap();
        let said = String::from_utf8(out.stdout).unwrap();
        let noted = std::fs::read_to_string(&pid_file).unwrap();
        assert_eq!(
            said.trim(),
            format!("{}:it's here", noted.trim()),
            "it became the command"
        );
        assert!(
            !env_file.exists(),
            "the variables' file is removed once read"
        );
        // A "pane" with a program running in it, watched: in a process group of its own, so the shell
        // and its program end together. Its program runs until the test ends it, however slow the machine.
        use std::os::unix::process::CommandExt;
        let mut shell = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 600; :"])
            .process_group(0)
            .spawn()
            .unwrap();
        std::fs::write(&pid_file, format!("{}\n", shell.id())).unwrap();
        let mut watcher = std::process::Command::new("/bin/sh")
            .args(["-c", WATCH_SCRIPT, "watch"])
            .arg(&dir)
            .spawn()
            .unwrap();
        let pane = HostPane {
            dir: dir.clone(),
            key: "p1_0".into(),
        };
        // The watcher's first look done (its heartbeat): until then `state` would take it for gone and
        // start the app's own watcher beside this one.
        until("the watcher's first look (its heartbeat)", || {
            dir.join(ALIVE).exists().then_some(())
        });
        // The shell's program as the watcher saw it once it runs: a look between the shell's fork and its
        // child's exec sees the child as "sh", the next one "sleep".
        let seen = until("the watcher to see the pane's sleep", || {
            pane.state().filter(|s| s.children == ["sleep"])
        });
        assert_eq!(seen.pid, shell.id());
        // Its terminal's foreground group, as /proc has it (the test's own terminal's, or none).
        let stat = std::fs::read_to_string(format!("/proc/{}/stat", shell.id())).unwrap();
        let tpgid: i32 = stat[stat.rfind(')').unwrap() + 2..]
            .split_whitespace()
            .nth(5)
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(seen.foreground, tpgid);
        // The shell and its sleep ended together.
        unsafe { libc::kill(-(shell.id() as i32), libc::SIGKILL) };
        let _ = shell.wait();
        until("the watcher to see the shell gone", || {
            pane.state().is_none().then_some(())
        });
        drop(pane);
        assert!(!pid_file.exists(), "its files go with it");
        // No pane left: the watcher ends by itself (ten empty looks), its heartbeat with it.
        let ended = until("the watcher to end once no pane was left", || {
            watcher.try_wait().unwrap()
        });
        assert!(ended.success(), "the watcher ended well: {ended}");
        assert!(!dir.join(ALIVE).exists());
        // Files that are not a pane's are never touched.
        let stray = root.join("stray.env");
        std::fs::write(&stray, "x").unwrap();
        let refused = std::process::Command::new("/bin/sh")
            .args(["-c", PANE_SCRIPT, PANE_ARG0])
            .arg(root.join("stray.pid"))
            .arg(&stray)
            .args(["/bin/true"])
            .status()
            .unwrap();
        assert_eq!(refused.code(), Some(125));
        assert!(stray.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_stale_heartbeat_is_a_watcher_gone() {
        let now = std::time::SystemTime::now();
        assert!(alive(Some(now), now));
        assert!(alive(Some(now - std::time::Duration::from_secs(4)), now));
        assert!(!alive(Some(now - std::time::Duration::from_secs(6)), now));
        // None yet; a clock moved back is taken as fresh.
        assert!(!alive(None, now));
        assert!(alive(Some(now + std::time::Duration::from_secs(60)), now));
    }

    #[test]
    fn a_state_names_the_shell_its_foreground_and_its_programs() {
        assert_eq!(
            parse_state("4242 4300\nvim\nmake\n"),
            Some(HostState {
                pid: 4242,
                foreground: 4300,
                children: vec!["vim".into(), "make".into()]
            })
        );
        assert_eq!(
            parse_state("4242 4242\n").map(|s| s.children.len()),
            Some(0)
        );
        assert_eq!(parse_state("gone\n"), None);
        assert_eq!(parse_state(""), None);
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
