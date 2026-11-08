//! The Termpaper the harness starts: the program given, with the run's profile (--profile, so it never
//! touches the user's own settings, sessions or running Termpaper), the harness's address and token,
//! its main window's bounds, and, in the harness's own test, no focus. Its output goes nowhere: its log
//! is termpaper.log, in the profile. It is only ever stopped through the handle this harness holds of
//! the process it started (asked to quit first): no other process is looked up or stopped.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use termpaper_harness_protocol::{self as wire, Bounds};

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How Termpaper is started.
#[derive(Clone, Debug)]
pub struct Launch {
    pub program: PathBuf,
    pub profile: PathBuf,
    pub url: String,
    pub token: String,
    pub bounds: Bounds,
    pub unfocused: bool,
}

impl Launch {
    /// The command line and environment (the token's value aside, which is never logged).
    pub fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command
            .arg("--profile")
            .arg(&self.profile)
            .env(wire::ENV_URL, &self.url)
            .env(wire::ENV_TOKEN, &self.token)
            .env(wire::ENV_BOUNDS, self.bounds.to_env())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if self.unfocused {
            command.env(wire::ENV_UNFOCUSED, "1");
        } else {
            command.env_remove(wire::ENV_UNFOCUSED);
        }
        if let Some(dir) = self.program.parent() {
            command.current_dir(dir);
        }
        command
    }

    /// What the log says of a start.
    pub fn describe(&self) -> Value {
        json!({
            "program": self.program.to_string_lossy(),
            "profile": self.profile.to_string_lossy(),
            "url": self.url,
            "bounds": self.bounds,
            "unfocused": self.unfocused,
        })
    }
}

/// Termpaper's log in a profile.
pub fn log_of(profile: &Path) -> PathBuf {
    profile.join("logs").join("termpaper.log")
}

/// The process started, watched until it exits.
pub struct Process {
    child: Arc<Mutex<Option<Child>>>,
    pub pid: u32,
}

impl Process {
    /// Starts it; `exited` hears its exit status once it ends.
    pub fn start(
        launch: &Launch,
        exited: impl Fn(Option<i32>) + Send + 'static,
    ) -> Result<Process, String> {
        let child = launch
            .command()
            .spawn()
            .map_err(|e| format!("{}: {e}", launch.program.display()))?;
        Ok(Process::watch(child, exited))
    }

    /// Watches `child` until it exits (a look four times a second), then tells `exited`.
    fn watch(child: Child, exited: impl Fn(Option<i32>) + Send + 'static) -> Process {
        let pid = child.id();
        let child = Arc::new(Mutex::new(Some(child)));
        let watched = child.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(250));
            let mut slot = lock(&watched);
            let Some(running) = slot.as_mut() else {
                return;
            };
            match running.try_wait() {
                Ok(None) => {}
                Ok(Some(status)) => {
                    *slot = None;
                    drop(slot);
                    exited(status.code());
                    return;
                }
                Err(_) => return,
            }
        });
        Process { child, pid }
    }

    pub fn running(&self) -> bool {
        lock(&self.child).is_some()
    }

    /// Waits up to `timeout` for it to exit by itself; whether it did.
    pub fn wait(&self, timeout: Duration) -> bool {
        let until = Instant::now() + timeout;
        while self.running() {
            if Instant::now() >= until {
                return false;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        true
    }

    /// Stops the process this harness started, through its own handle (never by name or by a pid
    /// looked up), when it has not exited by itself.
    pub fn kill(&self) {
        if let Some(child) = lock(&self.child).as_mut() {
            let _ = child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch(unfocused: bool) -> Launch {
        Launch {
            program: PathBuf::from("/opt/tp/termpaper"),
            profile: PathBuf::from("/tmp/p"),
            url: "ws://127.0.0.1:5000/".into(),
            token: "t0k".into(),
            bounds: Bounds {
                x: 1.0,
                y: 2.0,
                width: 900.0,
                height: 600.0,
            },
            unfocused,
        }
    }

    fn env_of(command: &Command, name: &str) -> Option<Option<String>> {
        command
            .get_envs()
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
    }

    #[test]
    fn termpaper_gets_its_profile_the_address_token_and_bounds() {
        let command = launch(false).command();
        let args: Vec<_> = command
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            ["--profile", &PathBuf::from("/tmp/p").to_string_lossy()]
        );
        assert_eq!(
            env_of(&command, wire::ENV_URL),
            Some(Some("ws://127.0.0.1:5000/".into()))
        );
        assert_eq!(env_of(&command, wire::ENV_TOKEN), Some(Some("t0k".into())));
        assert_eq!(
            env_of(&command, wire::ENV_BOUNDS),
            Some(Some("1,2,900,600".into()))
        );
        // An unfocused value the harness itself was started with does not reach a run that takes the focus.
        assert_eq!(env_of(&command, wire::ENV_UNFOCUSED), Some(None));
        assert_eq!(
            env_of(&launch(true).command(), wire::ENV_UNFOCUSED),
            Some(Some("1".into()))
        );
    }

    #[test]
    fn the_token_is_not_in_what_is_logged() {
        assert!(!launch(false).describe().to_string().contains("t0k"));
    }

    #[test]
    fn a_program_that_ends_is_heard_and_one_that_cannot_start_is_said() {
        let (program, args): (&str, &[&str]) = if cfg!(windows) {
            ("cmd.exe", &["/c", "exit 3"])
        } else {
            ("sh", &["-c", "exit 3"])
        };
        let heard = Arc::new(Mutex::new(None));
        let into = heard.clone();
        let child = Command::new(program).args(args).spawn().unwrap();
        let process = Process::watch(child, move |code| *lock(&into) = Some(code));
        assert!(process.wait(Duration::from_secs(10)));
        assert!(!process.running());
        // Told just after the slot empties.
        assert!((0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            *lock(&heard) == Some(Some(3))
        }));
        let missing = Launch {
            program: PathBuf::from("/no/such/termpaper"),
            ..launch(false)
        };
        assert!(Process::start(&missing, |_| {}).is_err());
    }
}
