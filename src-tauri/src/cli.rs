use clap::Parser;
use std::ffi::OsString;

#[derive(Parser, Debug, Clone, Default)]
#[command(name = "termpaper", version)]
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
}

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
    /// Parses a command line (the program first). Everything after the first `-w` or `-W` is the
    /// command, taken as it is, flags and all (`termpaper -w ls -la --color`): only what comes
    /// before it is Termpaper's.
    pub fn parse_line<I, T>(line: I) -> Result<Args, clap::Error>
    where
        I: IntoIterator<Item = T>,
        T: Into<OsString>,
    {
        let line: Vec<OsString> = line.into_iter().map(Into::into).collect();
        let at = line
            .iter()
            .skip(1)
            .position(|a| a == "-w" || a == "-W")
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
        } else {
            args.detach = Some(command);
        }
        Ok(args)
    }

    /// What `-w`/`-W` asked for, if either was given.
    pub fn spawn(&self) -> Option<Spawn> {
        match (&self.wait, &self.detach) {
            (Some(command), _) => Some(Spawn {
                mode: SpawnMode::Wait,
                command: command.clone(),
            }),
            (None, Some(command)) => Some(Spawn {
                mode: SpawnMode::Detach,
                command: command.clone(),
            }),
            (None, None) => None,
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
    fn the_hidden_launch_flags_parse() {
        let args = Args::parse_line(["termpaper", "--spawn-server", "--profile", "/p"]).unwrap();
        assert!(args.spawn_server);
        let args = Args::parse_line(["termpaper", "--spawn-waiter", "1234"]).unwrap();
        assert_eq!(args.spawn_waiter.as_deref(), Some("1234"));
        assert_eq!(args.spawn(), None);
    }
}
