//! The Termpaper the harness starts: the program given, with the run's profile (--profile, so it never
//! touches the user's own settings, sessions or running Termpaper), the harness's address and token,
//! its main window's bounds, and, in the harness's own test, no focus. Its output goes nowhere: its log
//! is termpaper.log, in the profile. It is only ever stopped through the handle this harness holds of
//! the process it started (asked to quit first): no other process is looked up or stopped. It runs with
//! everything it starts (its web views, its shells) in a group of its own: a Windows job object that
//! ends with the harness (so a harness that dies takes them with it), a process group on Linux and
//! macOS. Stopping it stops the group.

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
    /// Where its standard output and errors go, added to at each start: what it says outside its log
    /// (GTK's and the system's messages, a crash's last words). Nowhere when None.
    pub output: Option<PathBuf>,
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
            // A panic's backtrace, in termpaper-output.txt.
            .env("RUST_BACKTRACE", "1")
            .stdin(Stdio::null());
        let output = self.output.as_ref().and_then(|path| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .ok()
        });
        match output.and_then(|file| Some((file.try_clone().ok()?, file))) {
            Some((out, err)) => command.stdout(out).stderr(err),
            None => command.stdout(Stdio::null()).stderr(Stdio::null()),
        };
        if self.unfocused {
            command.env(wire::ENV_UNFOCUSED, "1");
        } else {
            command.env_remove(wire::ENV_UNFOCUSED);
        }
        if let Some(dir) = self.program.parent() {
            command.current_dir(dir);
        }
        // A process group of its own, which its shells join: stopped as one (`Process::kill`).
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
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
    /// Windows: the job it and what it starts are in; closed with this, which ends them.
    #[cfg(windows)]
    job: Option<job::Job>,
}

/// Windows: a job object that ends every process in it when its last handle closes.
#[cfg(windows)]
mod job {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct Job(HANDLE);

    // The handle is only ever used to count, end and close the job, from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        /// A new job holding `child` (its processes from here on are in it too).
        pub fn holding(child: &std::process::Child) -> Result<Job, String> {
            use std::os::windows::io::AsRawHandle;
            unsafe {
                let job = Job(CreateJobObjectW(None, windows::core::PCWSTR::null())
                    .map_err(|e| e.to_string())?);
                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const std::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
                .map_err(|e| e.to_string())?;
                AssignProcessToJobObject(job.0, HANDLE(child.as_raw_handle()))
                    .map_err(|e| e.to_string())?;
                Ok(job)
            }
        }

        /// How many processes in the job are running; none when it cannot be asked.
        pub fn running(&self) -> u32 {
            let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            unsafe {
                QueryInformationJobObject(
                    Some(self.0),
                    JobObjectBasicAccountingInformation,
                    &mut info as *mut _ as *mut std::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                    None,
                )
                .map_or(0, |()| info.ActiveProcesses)
            }
        }

        /// Ends every process in the job.
        pub fn end(&self) {
            unsafe {
                let _ = TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

impl Process {
    /// Starts it; `exited` hears its exit status once it ends: its code, or the signal that ended it.
    pub fn start(
        launch: &Launch,
        exited: impl Fn(Option<i32>, Option<i32>) + Send + 'static,
    ) -> Result<Process, String> {
        let child = launch
            .command()
            .spawn()
            .map_err(|e| format!("{}: {e}", launch.program.display()))?;
        #[cfg(windows)]
        let job = job::Job::holding(&child);
        #[allow(unused_mut)]
        let mut process = Process::watch(child, exited);
        #[cfg(windows)]
        match job {
            Ok(job) => process.job = Some(job),
            // Without one it is still stopped through its own handle, its children aside.
            Err(e) => eprintln!("termpaper-harness: no job object for Termpaper: {e}"),
        }
        Ok(process)
    }

    /// Watches `child` until it exits (a look four times a second), then tells `exited`.
    fn watch(child: Child, exited: impl Fn(Option<i32>, Option<i32>) + Send + 'static) -> Process {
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
                    #[cfg(unix)]
                    let signal = std::os::unix::process::ExitStatusExt::signal(&status);
                    #[cfg(not(unix))]
                    let signal = None;
                    exited(status.code(), signal);
                    return;
                }
                Err(_) => return,
            }
        });
        Process {
            child,
            pid,
            #[cfg(windows)]
            job: None,
        }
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

    /// Waits up to `timeout`, once it has exited, for what it started to end too (Windows: its web
    /// views, which hold the profile's WebView2 folder a moment after it; a Termpaper started on that
    /// folder before they end can wait a minute and never load its page); whether they did. Elsewhere
    /// there is nothing to wait for.
    pub fn settle(&self, timeout: Duration) -> bool {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            let until = Instant::now() + timeout;
            while job.running() > 0 {
                if Instant::now() >= until {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        #[cfg(not(windows))]
        let _ = timeout;
        true
    }

    /// Stops the process this harness started, and everything it started, through the harness's own
    /// handles (never by name or by a pid looked up), when it has not exited by itself: its job on
    /// Windows, its process group elsewhere (the group's id is its own pid, still its while it is
    /// unreaped or any process of the group lives).
    pub fn kill(&self) {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.end();
        }
        if let Some(child) = lock(&self.child).as_mut() {
            #[cfg(unix)]
            unsafe {
                libc::killpg(self.pid as libc::pid_t, libc::SIGKILL);
            }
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
            output: None,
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
        let process = Process::watch(child, move |code, _| *lock(&into) = Some(code));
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
        assert!(Process::start(&missing, |_, _| {}).is_err());
    }
}
