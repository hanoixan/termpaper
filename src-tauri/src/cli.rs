use clap::Parser;
use std::ffi::OsString;

#[derive(Parser, Debug, Clone, Default)]
#[command(name = "termpaper", version = env!("TERMPAPER_VERSION"))]
pub struct Args {
    /// Shell executable to launch
    #[arg(short, long)]
    pub shell: Option<String>,
    /// Run a built-in self-test ("canvas", "render" or "app"), write a report and exit. Its windows
    /// never take the focus, and it keeps its state in a scratch profile (--profile, or a new folder
    /// under the temp folder)
    #[arg(long = "self-test")]
    pub self_test: Option<String>,
    /// Where --self-test writes its JSON report
    #[arg(long)]
    pub report: Option<String>,
    /// A profile folder holding everything the run keeps: settings, saved sessions, presets, the log
    /// and the WebView2 data. Such a run never forwards to (or hears from) another running Termpaper
    #[arg(long)]
    pub profile: Option<String>,
    /// The run's windows never take the focus (an install test's: the installer starts it again so)
    #[arg(long, hide = true)]
    pub unfocused: bool,
    /// Open a new Termpaper window, the size of this one, running COMMAND in this shell's kind of
    /// shell, folder and environment (or just that shell, with no COMMAND), and wait for it: exits
    /// with its status. Ctrl+C here reaches the command; Ctrl+Z and bg let it go on in the background.
    /// Everything after -w is the command. Linux and macOS
    #[arg(short = 'w', value_name = "COMMAND", num_args = 0.., allow_hyphen_values = true)]
    pub wait: Option<Vec<String>>,
    /// As -w, but returns at once, leaving a waiter in the background. Everything after -W is the
    /// command
    #[arg(short = 'W', value_name = "COMMAND", num_args = 0.., allow_hyphen_values = true)]
    pub detach: Option<Vec<String>>,
    /// Started by -w/-W, with no Termpaper running: open no window of its own, only the ones asked for
    #[arg(long, hide = true)]
    pub spawn_server: bool,
    /// Windows: the waiter -W leaves, holding the connection it inherited (its handle)
    #[arg(long, hide = true)]
    pub spawn_waiter: Option<String>,
    /// Open a new Termpaper window running COMMAND, and return at once (as -W): what a desktop's
    /// terminal launcher asks of its terminal (xdg-terminal-exec, x-terminal-emulator). Everything
    /// after -e (or after --) is the command
    #[arg(short = 'e', value_name = "COMMAND", num_args = 0.., allow_hyphen_values = true)]
    pub exec: Option<Vec<String>>,
    /// Run the command after -- (or -e) with no window at all: its output passes through, and
    /// Termpaper exits with its exit code. For scripts: termpaper --silent -- COMMAND [ARGS...]
    #[arg(long)]
    pub silent: bool,
    /// With -e: the tab's title (xdg-terminal-exec's X-TerminalArgTitle, x-terminal-emulator's -T)
    #[arg(short = 'T', long, value_name = "TITLE")]
    pub title: Option<String>,
    /// With -e: the folder the command runs in (xdg-terminal-exec's X-TerminalArgDir)
    #[arg(long = "working-directory", value_name = "DIR")]
    pub working_directory: Option<String>,
    /// With -e: keep the window open when the command ends (xdg-terminal-exec's X-TerminalArgHold)
    #[arg(long)]
    pub hold: bool,
    /// Make Termpaper the system's default terminal (on), stop it being so (off, putting back the one
    /// before), or say whether it is (status). Windows; needs Windows Terminal installed
    #[arg(long = "default-terminal", value_name = "on|off|status")]
    pub default_terminal: Option<String>,
}

/// How COM starts a local server (Windows): Termpaper for the default terminal's handoff
/// (win_handoff_server.rs), which opens only the windows handed to it.
fn is_embedding(arg: &OsString) -> bool {
    let a = arg.to_string_lossy();
    a.eq_ignore_ascii_case("-Embedding") || a.eq_ignore_ascii_case("/Embedding")
}

/// Whether the line is COM's start (`-Embedding` before any command marker), for the default
/// terminal's handoff: one that finds Termpaper running hands itself to it, which then serves the
/// handoff (the switch may have been turned on since it started, from the command line).
pub fn is_com_start<T: AsRef<std::ffi::OsStr>>(line: &[T]) -> bool {
    let line: Vec<OsString> = line.iter().map(|a| a.as_ref().to_owned()).collect();
    let marker = line
        .iter()
        .skip(1)
        .position(|a| COMMAND_MARKERS.iter().any(|m| a == m))
        .map_or(line.len(), |i| i + 1);
    line[1.min(line.len())..marker].iter().any(is_embedding)
}

/// The flags after which the rest of the line is the command, word for word.
const COMMAND_MARKERS: [&str; 4] = ["-w", "-W", "-e", "--"];

/// How `--silent` was used wrongly.
pub const SILENT_USAGE: &str =
    "--silent needs a command after -- (or -e): termpaper --silent -- COMMAND [ARGS...]";

/// Whether `termpaper -w`/`-W` waits for the command (`Wait`) or returns at once (`Detach`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpawnMode {
    Wait,
    Detach,
}

/// What `-w`/`-W` asked for: the mode, and the command after it, word for word (empty: the shell).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spawn {
    pub mode: SpawnMode,
    pub command: Vec<String>,
}

impl Args {
    /// Parses a command line (the program first). Everything after the first `-w`, `-W`, `-e` or
    /// `--` is the command, taken as it is, flags and all (`termpaper -w ls -la --color`): only what
    /// comes before it is Termpaper's.
    pub fn parse_line<I, T>(line: I) -> Result<Args, clap::Error>
    where
        I: IntoIterator<Item = T>,
        T: Into<OsString>,
    {
        let line: Vec<OsString> = line.into_iter().map(Into::into).collect();
        // COM's -Embedding (before any command marker): a start that opens no window of its own.
        let marker = line
            .iter()
            .skip(1)
            .position(|a| COMMAND_MARKERS.iter().any(|m| a == m))
            .map_or(line.len(), |i| i + 1);
        if line[1.min(line.len())..marker].iter().any(is_embedding) {
            let rest: Vec<OsString> = line
                .iter()
                .enumerate()
                .filter(|(i, a)| *i == 0 || *i >= marker || !is_embedding(a))
                .map(|(_, a)| a.clone())
                .collect();
            let mut args = Args::parse_line(rest)?;
            args.spawn_server = true;
            return Ok(args);
        }
        let at = line
            .iter()
            .skip(1)
            .position(|a| COMMAND_MARKERS.iter().any(|m| a == m))
            .map(|i| i + 1);
        let Some(at) = at else {
            return Args::try_parse_from(line);
        };
        let mut args = Args::try_parse_from(&line[..at])?;
        let command: Vec<String> = line[at + 1..]
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        if line[at] == "-w" {
            args.wait = Some(command);
        } else if line[at] == "-W" {
            args.detach = Some(command);
        } else {
            args.exec = Some(command);
        }
        Ok(args)
    }

    /// The command `--silent` runs (None without `--silent`); an error for `--silent` with no
    /// command, or with `-w`/`-W` (which open a window).
    pub fn silent_command(&self) -> Result<Option<Vec<String>>, &'static str> {
        if !self.silent {
            return Ok(None);
        }
        match &self.exec {
            Some(command)
                if !command.is_empty() && self.wait.is_none() && self.detach.is_none() =>
            {
                Ok(Some(command.clone()))
            }
            _ => Err(SILENT_USAGE),
        }
    }

    /// What `-w`/`-W` asked for, if either was given; `-e`/`--` (without `--silent`) asks as `-W`.
    pub fn spawn(&self) -> Option<Spawn> {
        if self.silent {
            return None;
        }
        match (&self.wait, &self.detach) {
            (Some(command), _) => Some(Spawn {
                mode: SpawnMode::Wait,
                command: command.clone(),
            }),
            (None, Some(command)) => Some(Spawn {
                mode: SpawnMode::Detach,
                command: command.clone(),
            }),
            (None, None) => self.exec.as_ref().map(|command| Spawn {
                mode: SpawnMode::Detach,
                command: command.clone(),
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spawn_of(line: &[&str]) -> Option<Spawn> {
        Args::parse_line(line).unwrap().spawn()
    }

    fn wait(command: &[&str]) -> Option<Spawn> {
        Some(Spawn {
            mode: SpawnMode::Wait,
            command: command.iter().map(|s| s.to_string()).collect(),
        })
    }

    fn detach(command: &[&str]) -> Option<Spawn> {
        Some(Spawn {
            mode: SpawnMode::Detach,
            command: command.iter().map(|s| s.to_string()).collect(),
        })
    }

    #[test]
    fn a_plain_launch_spawns_nothing() {
        assert_eq!(spawn_of(&["termpaper"]), None);
        assert_eq!(spawn_of(&["termpaper", "--shell", "bash"]), None);
    }

    #[test]
    fn dash_w_takes_the_command_after_it() {
        assert_eq!(spawn_of(&["termpaper", "-w", "top"]), wait(&["top"]));
        assert_eq!(spawn_of(&["termpaper", "-W", "top"]), detach(&["top"]));
    }

    #[test]
    fn with_no_command_it_is_the_shell() {
        assert_eq!(spawn_of(&["termpaper", "-w"]), wait(&[]));
        assert_eq!(spawn_of(&["termpaper", "-W"]), detach(&[]));
    }

    #[test]
    fn the_rest_of_the_line_is_the_commands_flags_and_all() {
        assert_eq!(
            spawn_of(&[
                "termpaper",
                "-w",
                "ls",
                "-la",
                "--color",
                "-w",
                "--profile",
                "x"
            ]),
            wait(&["ls", "-la", "--color", "-w", "--profile", "x"])
        );
        assert_eq!(
            spawn_of(&["termpaper", "-W", "--", "a b", ""]),
            detach(&["--", "a b", ""])
        );
        let args = Args::parse_line(["termpaper", "-w", "vim", "--profile", "x"]).unwrap();
        assert_eq!(
            args.profile, None,
            "the command's own flags are not Termpaper's"
        );
    }

    #[test]
    fn termpapers_own_flags_go_before_it() {
        let args =
            Args::parse_line(["termpaper", "--profile", "/p", "-W", "make", "test"]).unwrap();
        assert_eq!(args.profile.as_deref(), Some("/p"));
        assert_eq!(args.spawn(), detach(&["make", "test"]));
        assert!(Args::parse_line(["termpaper", "--nope", "-w", "top"]).is_err());
    }

    #[test]
    fn the_first_of_them_counts() {
        assert_eq!(
            spawn_of(&["termpaper", "-W", "-w", "x"]),
            detach(&["-w", "x"])
        );
    }

    #[test]
    fn dash_e_and_dash_dash_open_a_window_and_return_as_dash_capital_w() {
        assert_eq!(spawn_of(&["termpaper", "-e", "top"]), detach(&["top"]));
        assert_eq!(
            spawn_of(&["termpaper", "--", "vim", "-R", "--", "f"]),
            detach(&["vim", "-R", "--", "f"])
        );
        assert_eq!(spawn_of(&["termpaper", "-e"]), detach(&[]));
        assert_eq!(
            spawn_of(&["termpaper", "-e", "ls", "-w", "x"]),
            detach(&["ls", "-w", "x"])
        );
        // x-terminal-emulator's caller gives a title first.
        let args = Args::parse_line(["termpaper", "-T", "Mail", "-e", "mutt"]).unwrap();
        assert_eq!(args.title.as_deref(), Some("Mail"));
        assert_eq!(args.spawn(), detach(&["mutt"]));
    }

    #[test]
    fn silent_runs_the_command_after_dash_dash_or_dash_e_and_opens_nothing() {
        let args =
            Args::parse_line(["termpaper", "--silent", "--", "git", "status", "-s"]).unwrap();
        assert_eq!(
            args.silent_command(),
            Ok(Some(vec!["git".into(), "status".into(), "-s".into()]))
        );
        assert_eq!(args.spawn(), None, "a silent run asks for no window");
        let args = Args::parse_line(["termpaper", "--silent", "-e", "make", "--silent"]).unwrap();
        assert_eq!(
            args.silent_command(),
            Ok(Some(vec!["make".into(), "--silent".into()]))
        );
        let args = Args::parse_line(["termpaper", "--", "x", "--silent"]).unwrap();
        assert_eq!(
            args.silent_command(),
            Ok(None),
            "the command's own --silent"
        );
    }

    #[test]
    fn com_s_embedding_start_opens_no_window_of_its_own() {
        for word in ["-Embedding", "/Embedding", "-embedding"] {
            let args = Args::parse_line(["termpaper", word]).unwrap();
            assert!(args.spawn_server, "{word}");
            assert_eq!(args.spawn(), None);
        }
        // A command's own -Embedding is the command's.
        let args = Args::parse_line(["termpaper", "-e", "app", "-Embedding"]).unwrap();
        assert!(!args.spawn_server);
        assert_eq!(args.exec, Some(vec!["app".into(), "-Embedding".into()]));
        let args = Args::parse_line(["termpaper"]).unwrap();
        assert!(!args.spawn_server);
        assert!(is_com_start(&["termpaper", "-Embedding"]));
        assert!(is_com_start(&["termpaper", "--profile", "p", "/embedding"]));
        assert!(!is_com_start(&["termpaper", "-e", "app", "-Embedding"]));
        assert!(!is_com_start(&["termpaper", "--spawn-server"]));
        assert!(!is_com_start::<&str>(&[]));
    }

    #[test]
    fn a_launchers_title_folder_and_hold_come_before_dash_e() {
        let args = Args::parse_line([
            "termpaper",
            "--title=Mail",
            "--working-directory=/tmp",
            "--hold",
            "-e",
            "mutt",
            "--hold",
        ])
        .unwrap();
        assert_eq!(args.title.as_deref(), Some("Mail"));
        assert_eq!(args.working_directory.as_deref(), Some("/tmp"));
        assert!(args.hold);
        assert_eq!(args.exec, Some(vec!["mutt".into(), "--hold".into()]));
    }

    #[test]
    fn default_terminal_takes_its_word() {
        let args = Args::parse_line(["termpaper", "--default-terminal", "off"]).unwrap();
        assert_eq!(args.default_terminal.as_deref(), Some("off"));
    }

    #[test]
    fn silent_without_a_command_is_a_mistake() {
        for line in [
            &["termpaper", "--silent"][..],
            &["termpaper", "--silent", "--"],
            &["termpaper", "--silent", "-w", "top"],
            &["termpaper", "--silent", "-W", "top"],
        ] {
            let args = Args::parse_line(line).unwrap();
            assert_eq!(args.silent_command(), Err(SILENT_USAGE), "{line:?}");
        }
    }

    #[test]
    fn the_hidden_launch_flags_parse() {
        let args = Args::parse_line(["termpaper", "--spawn-server", "--profile", "/p"]).unwrap();
        assert!(args.spawn_server);
        let args = Args::parse_line(["termpaper", "--spawn-waiter", "1234"]).unwrap();
        assert_eq!(args.spawn_waiter.as_deref(), Some("1234"));
        assert_eq!(args.spawn(), None);
    }
}
