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
    /// macOS: started as its own responsible process (`disclaimed::spawn`), as when the user starts it,
    /// not the harness's; elsewhere nothing. The soak's, so that its WebKit services name Termpaper.
    pub disclaim: bool,
    /// More of Termpaper's environment (a check list's `env`).
    pub env: Vec<(String, String)>,
    /// What an agent's shell added to the harness's environment, left out of Termpaper's
    /// (`agent_env::own`): names only, logged at each start.
    pub remove_env: Vec<String>,
}

impl Launch {
    /// The command line and environment (the token's value aside, which is never logged).
    pub fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        // Termpaper starts as from the user's desktop, not from an agent's shell: what the agent's shell
        // added goes (agent_env.rs; a check list's `env`, below, may set any of it again).
        for name in &self.remove_env {
            command.env_remove(name);
        }
        command
            .arg("--profile")
            .arg(&self.profile)
            .env(wire::ENV_URL, &self.url)
            .env(wire::ENV_TOKEN, &self.token)
            .env(wire::ENV_BOUNDS, self.bounds.to_env())
            // A panic's backtrace, in termpaper-output.txt.
            .env("RUST_BACKTRACE", "1")
            // Run as started: a Termpaper that inherited Windows' Redirection Guard would otherwise start
            // again through the desktop shell (src-tauri/src/redirection_guard.rs), a process the harness
            // did not start, without this environment.
            .env("TERMPAPER_KEEP_REDIRECTION_GUARD", "1")
            .envs(self.env.iter().map(|(k, v)| (k, v)))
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
            "disclaim": self.disclaim && cfg!(target_os = "macos"),
            "agentVariablesRemoved": self.remove_env,
        })
    }
}

/// Termpaper's log in a profile.
pub fn log_of(profile: &Path) -> PathBuf {
    profile.join("logs").join("termpaper.log")
}

/// What is held of the process started: the child, or on macOS its pid, when it was spawned disclaimed.
enum Running {
    Child(Child),
    #[cfg(target_os = "macos")]
    Pid(libc::pid_t),
}

impl Running {
    /// Its exit, once it has: its code, or the signal that ended it.
    fn try_wait(&mut self) -> std::io::Result<Option<(Option<i32>, Option<i32>)>> {
        match self {
            Running::Child(child) => Ok(child.try_wait()?.map(|status| {
                #[cfg(unix)]
                let signal = std::os::unix::process::ExitStatusExt::signal(&status);
                #[cfg(not(unix))]
                let signal = None;
                (status.code(), signal)
            })),
            #[cfg(target_os = "macos")]
            Running::Pid(pid) => {
                let mut status = 0;
                // SAFETY: waitpid on our own child's pid, with a valid status pointer.
                match unsafe { libc::waitpid(*pid, &mut status, libc::WNOHANG) } {
                    0 => Ok(None),
                    r if r < 0 => Err(std::io::Error::last_os_error()),
                    _ if libc::WIFEXITED(status) => {
                        Ok(Some((Some(libc::WEXITSTATUS(status)), None)))
                    }
                    _ if libc::WIFSIGNALED(status) => {
                        Ok(Some((None, Some(libc::WTERMSIG(status)))))
                    }
                    _ => Ok(None),
                }
            }
        }
    }

    fn kill(&mut self) {
        match self {
            Running::Child(child) => {
                let _ = child.kill();
            }
            #[cfg(target_os = "macos")]
            // SAFETY: kill takes plain integers; the pid is our own unreaped child.
            Running::Pid(pid) => unsafe {
                libc::kill(*pid, libc::SIGKILL);
            },
        }
    }
}

/// macOS: Termpaper spawned with its responsibility disclaimed (posix_spawn, with
/// responsibility_spawnattrs_setdisclaim, as Terminal starts what it runs): it is then its own
/// responsible process, and so are its web views' WebKit services, which sample.py finds by it. Its
/// process group, standard input, output, errors and folder are Command's (`Launch::command`).
#[cfg(target_os = "macos")]
mod disclaimed {
    use super::Launch;
    use std::ffi::{CString, OsStr};
    use std::os::unix::ffi::OsStrExt;

    extern "C" {
        fn responsibility_spawnattrs_setdisclaim(
            attr: *mut libc::posix_spawnattr_t,
            disclaim: libc::c_int,
        ) -> libc::c_int;
        fn posix_spawn_file_actions_addchdir_np(
            actions: *mut libc::posix_spawn_file_actions_t,
            path: *const libc::c_char,
        ) -> libc::c_int;
    }

    fn c(text: &OsStr) -> Result<CString, String> {
        CString::new(text.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn spawn(launch: &Launch) -> Result<libc::pid_t, String> {
        let command = launch.command();
        let program = c(command.get_program())?;
        let mut argv = vec![program.clone()];
        for a in command.get_args() {
            argv.push(c(a)?);
        }
        // The environment: this process's, with the command's changes.
        let mut env: std::collections::BTreeMap<std::ffi::OsString, std::ffi::OsString> =
            std::env::vars_os().collect();
        for (k, v) in command.get_envs() {
            match v {
                Some(v) => env.insert(k.to_os_string(), v.to_os_string()),
                None => env.remove(k),
            };
        }
        let envp: Vec<CString> = env
            .iter()
            .map(|(k, v)| {
                let mut kv = k.as_bytes().to_vec();
                kv.push(b'=');
                kv.extend_from_slice(v.as_bytes());
                CString::new(kv).map_err(|e| e.to_string())
            })
            .collect::<Result<_, _>>()?;
        let ptrs = |v: &[CString]| -> Vec<*mut libc::c_char> {
            v.iter()
                .map(|s| s.as_ptr() as *mut libc::c_char)
                .chain(std::iter::once(std::ptr::null_mut()))
                .collect()
        };
        let (argv_p, envp_p) = (ptrs(&argv), ptrs(&envp));
        let null = CString::new("/dev/null").unwrap();
        let output = launch
            .output
            .as_ref()
            .map(|p| c(p.as_os_str()))
            .transpose()?;
        let folder = command
            .get_current_dir()
            .map(|d| c(d.as_os_str()))
            .transpose()?;
        // SAFETY: every pointer passed is to a local (attr, actions, the CStrings, argv/envp) that outlives
        // posix_spawn; attr and actions are destroyed after it.
        unsafe {
            let mut attr: libc::posix_spawnattr_t = std::ptr::null_mut();
            let mut actions: libc::posix_spawn_file_actions_t = std::ptr::null_mut();
            if libc::posix_spawnattr_init(&mut attr) != 0 {
                return Err("posix_spawn's attributes could not be made".into());
            }
            if libc::posix_spawn_file_actions_init(&mut actions) != 0 {
                libc::posix_spawnattr_destroy(&mut attr);
                return Err("posix_spawn's file actions could not be made".into());
            }
            let result = (|| {
                // A process group of its own, which its shells join (`Process::kill`).
                // As Command's children: no descriptor of the harness's but the three the file actions
                // open (POSIX_SPAWN_CLOEXEC_DEFAULT), and SIGPIPE at its default, which Rust ignores here.
                let flags = libc::POSIX_SPAWN_SETPGROUP
                    | libc::POSIX_SPAWN_CLOEXEC_DEFAULT
                    | libc::POSIX_SPAWN_SETSIGDEF;
                libc::posix_spawnattr_setflags(&mut attr, flags as libc::c_short);
                libc::posix_spawnattr_setpgroup(&mut attr, 0);
                let mut defaults: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut defaults);
                libc::sigaddset(&mut defaults, libc::SIGPIPE);
                libc::posix_spawnattr_setsigdefault(&mut attr, &defaults);
                if responsibility_spawnattrs_setdisclaim(&mut attr, 1) != 0 {
                    return Err("responsibility_spawnattrs_setdisclaim failed".to_string());
                }
                libc::posix_spawn_file_actions_addopen(
                    &mut actions,
                    0,
                    null.as_ptr(),
                    libc::O_RDONLY,
                    0,
                );
                match &output {
                    Some(out) => {
                        let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_APPEND;
                        libc::posix_spawn_file_actions_addopen(
                            &mut actions,
                            1,
                            out.as_ptr(),
                            flags,
                            0o644,
                        );
                        libc::posix_spawn_file_actions_adddup2(&mut actions, 1, 2);
                    }
                    None => {
                        libc::posix_spawn_file_actions_addopen(
                            &mut actions,
                            1,
                            null.as_ptr(),
                            libc::O_WRONLY,
                            0,
                        );
                        libc::posix_spawn_file_actions_addopen(
                            &mut actions,
                            2,
                            null.as_ptr(),
                            libc::O_WRONLY,
                            0,
                        );
                    }
                }
                if let Some(folder) = &folder {
                    posix_spawn_file_actions_addchdir_np(&mut actions, folder.as_ptr());
                }
                let mut pid: libc::pid_t = 0;
                match libc::posix_spawn(
                    &mut pid,
                    program.as_ptr(),
                    &actions,
                    &attr,
                    argv_p.as_ptr(),
                    envp_p.as_ptr(),
                ) {
                    0 => Ok(pid),
                    e => Err(std::io::Error::from_raw_os_error(e).to_string()),
                }
            })();
            libc::posix_spawn_file_actions_destroy(&mut actions);
            libc::posix_spawnattr_destroy(&mut attr);
            result
        }
    }
}

/// The process started, watched until it exits.
pub struct Process {
    child: Arc<Mutex<Option<Running>>>,
    pub pid: u32,
    /// Windows: the job it and what it starts are in; closed with this, which ends them.
    #[cfg(windows)]
    job: Option<job::Job>,
}

/// Linux: the CPU time (user and system) of every process in process group `group`, from /proc.
#[cfg(target_os = "linux")]
fn group_cpu_time(group: u32) -> Option<Duration> {
    // SAFETY: sysconf takes and returns plain integers.
    let tick = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    if tick <= 0 {
        return None;
    }
    let mut ticks = 0u64;
    for entry in std::fs::read_dir("/proc").ok()?.flatten() {
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        // After the command's closing parenthesis: state, ppid, pgrp, ..., utime (14th field), stime (15th).
        let Some(rest) = stat.rfind(')').map(|i| &stat[i + 2..]) else {
            continue;
        };
        let fields: Vec<&str> = rest.split_whitespace().collect();
        if fields.get(2).and_then(|g| g.parse::<u32>().ok()) != Some(group) {
            continue;
        }
        let at = |i: usize| {
            fields
                .get(i)
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0)
        };
        ticks += at(11) + at(12);
    }
    Some(Duration::from_secs_f64(ticks as f64 / tick as f64))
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

    // SAFETY: the handle is only ever used to count, end and close the job, calls Windows allows from any
    // thread; it is closed once, on drop.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        /// A new job holding `child` (its processes from here on are in it too).
        pub fn holding(child: &std::process::Child) -> Result<Job, String> {
            use std::os::windows::io::AsRawHandle;
            // SAFETY: the job handle is owned by `Job` (closed on drop); the child's handle is live.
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
            // SAFETY: `info` is a live local of the size passed; the job handle is open.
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

        /// The CPU time every process the job has held used (user and kernel), in 100 ns units.
        pub fn cpu_time(&self) -> Option<i64> {
            let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            // SAFETY: `info` is a live local of the size passed; the job handle is open.
            unsafe {
                QueryInformationJobObject(
                    Some(self.0),
                    JobObjectBasicAccountingInformation,
                    &mut info as *mut _ as *mut std::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                    None,
                )
                .ok()?;
            }
            Some(info.TotalUserTime + info.TotalKernelTime)
        }

        /// How many processes in the job are web views (msedgewebview2.exe): a restart that keeps the
        /// shells leaves them (and their console hosts, and its holder) in the job, but the next start
        /// waits only for the web views, whose profile folder it opens.
        pub fn web_views_running(&self) -> u32 {
            use windows::Win32::System::Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            };
            let Some(ids) = self.process_ids() else {
                return self.running();
            };
            ids.iter()
                // SAFETY: `name` and `size` describe a live local buffer; the handle is closed here.
                .filter(|&&pid| unsafe {
                    let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
                    else {
                        return false;
                    };
                    let mut name = [0u16; 1024];
                    let mut size = name.len() as u32;
                    let got = QueryFullProcessImageNameW(
                        process,
                        PROCESS_NAME_WIN32,
                        windows::core::PWSTR(name.as_mut_ptr()),
                        &mut size,
                    );
                    let _ = CloseHandle(process);
                    got.is_ok()
                        && String::from_utf16_lossy(&name[..size as usize])
                            .to_lowercase()
                            .ends_with("msedgewebview2.exe")
                })
                .count() as u32
        }

        /// Whether process `pid` is in the job (false when the job cannot be asked).
        pub fn contains(&self, pid: u32) -> bool {
            self.process_ids().is_some_and(|ids| ids.contains(&pid))
        }

        /// The ids of the processes in the job (the first 1024), or None when it cannot be asked.
        fn process_ids(&self) -> Option<Vec<u32>> {
            use windows::Win32::System::JobObjects::{
                JobObjectBasicProcessIdList, JOBOBJECT_BASIC_PROCESS_ID_LIST,
            };
            // The list's ids start after its two u32 counts: one usize in on 64-bit, two on 32-bit.
            const IDS_AT: usize =
                std::mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList)
                    / std::mem::size_of::<usize>();
            // A header and room for 1024 ids; a usize buffer keeps the list's alignment.
            let mut buf = vec![0usize; IDS_AT + 1024];
            // SAFETY: the pointer and byte length describe `buf`, which outlives the call.
            let ok = unsafe {
                QueryInformationJobObject(
                    Some(self.0),
                    JobObjectBasicProcessIdList,
                    buf.as_mut_ptr() as *mut std::ffi::c_void,
                    (buf.len() * std::mem::size_of::<usize>()) as u32,
                    None,
                )
            };
            if ok.is_err() {
                return None;
            }
            // SAFETY: `buf` is usize-aligned, larger than the header, and the call filled it.
            let list = unsafe { &*(buf.as_ptr() as *const JOBOBJECT_BASIC_PROCESS_ID_LIST) };
            let ids = &buf[IDS_AT..IDS_AT + (list.NumberOfProcessIdsInList as usize).min(1024)];
            Some(ids.iter().map(|&pid| pid as u32).collect())
        }

        /// Ends every process in the job.
        pub fn end(&self) {
            // SAFETY: the job handle is open until drop.
            unsafe {
                let _ = TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle is owned by this Job and closed only here.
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
        #[cfg(target_os = "macos")]
        if launch.disclaim {
            let pid = disclaimed::spawn(launch)
                .map_err(|e| format!("{}: {e}", launch.program.display()))?;
            return Ok(Process::watch(Running::Pid(pid), pid as u32, exited));
        }
        let child = launch
            .command()
            .spawn()
            .map_err(|e| format!("{}: {e}", launch.program.display()))?;
        #[cfg(windows)]
        let job = job::Job::holding(&child);
        let pid = child.id();
        #[allow(unused_mut)]
        let mut process = Process::watch(Running::Child(child), pid, exited);
        #[cfg(windows)]
        match job {
            Ok(job) => process.job = Some(job),
            // Without one it is still stopped through its own handle, its children aside.
            Err(e) => eprintln!("termpaper-harness: no job object for Termpaper: {e}"),
        }
        Ok(process)
    }

    /// Watches `child` until it exits (a look four times a second), then tells `exited`.
    fn watch(
        child: Running,
        pid: u32,
        exited: impl Fn(Option<i32>, Option<i32>) + Send + 'static,
    ) -> Process {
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
                Ok(Some((code, signal))) => {
                    *slot = None;
                    drop(slot);
                    exited(code, signal);
                    return;
                }
                // A failed look is not an exit: the process may still run, and is still stopped through
                // its handle (`kill`), so the watch goes on.
                Err(_) => {}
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

    /// The CPU time Termpaper and its web views have used so far: on Windows its job's (every process it
    /// started, its shells too), on Linux its process group's (its web processes; a pane's shell has a session
    /// of its own). None elsewhere (macOS starts the web views' processes through launchd, apart from it).
    pub fn cpu_time(&self) -> Option<Duration> {
        #[cfg(windows)]
        return self
            .job
            .as_ref()
            .and_then(|j| j.cpu_time())
            .map(|t| Duration::from_nanos(t.max(0) as u64 * 100));
        #[cfg(target_os = "linux")]
        return group_cpu_time(self.pid);
        #[cfg(not(any(windows, target_os = "linux")))]
        None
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

    /// Windows: whether process `pid` is in its job, so ends with it (a restart's next run, started by its
    /// holder, should be). None elsewhere, or with no job.
    pub fn holds(&self, pid: u32) -> Option<bool> {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            return Some(job.contains(pid));
        }
        let _ = pid;
        None
    }

    /// As `settle`, but for its web views alone: after a restart that keeps the shells, they and what
    /// keeps them stay (see `Job::web_views_running`).
    pub fn settle_web_views(&self, timeout: Duration) -> bool {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            let until = Instant::now() + timeout;
            while job.web_views_running() > 0 {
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
            // SAFETY: killpg takes plain integers; the group is our child's.
            unsafe {
                libc::killpg(self.pid as libc::pid_t, libc::SIGKILL);
            }
            child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A restart that keeps the shells starts the next run from its holder: the harness checks that run is
    /// in its job (so the job ends it with the harness run) by its pid.
    #[cfg(windows)]
    #[test]
    fn a_job_says_which_processes_it_holds() {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut child = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "ping -n 30 127.0.0.1 >nul"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .unwrap();
        let job = job::Job::holding(&child).unwrap();
        assert!(job.contains(child.id()));
        assert!(!job.contains(std::process::id()));
        job.end();
        let _ = child.wait();
    }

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
            disclaim: false,
            env: Vec::new(),
            remove_env: Vec::new(),
        }
    }

    fn env_of(command: &Command, name: &str) -> Option<Option<String>> {
        command
            .get_envs()
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
    }

    #[test]
    fn what_an_agents_shell_added_is_left_out_and_a_check_list_may_set_it_again() {
        // The owner's report of 2026-11-21: panes that inherited the agent's NO_COLOR=1 drew no color.
        let mut agent = launch(false);
        agent.remove_env = vec!["NO_COLOR".into(), "CLAUDECODE".into()];
        let command = agent.command();
        assert_eq!(env_of(&command, "NO_COLOR"), Some(None));
        assert_eq!(env_of(&command, "CLAUDECODE"), Some(None));
        // A check list's env sets it again.
        agent.env = vec![("NO_COLOR".into(), "1".into())];
        let command = agent.command();
        assert_eq!(env_of(&command, "NO_COLOR"), Some(Some("1".into())));
        // Nothing removed: nothing said of it.
        assert_eq!(env_of(&launch(false).command(), "NO_COLOR"), None);
        assert_eq!(
            agent.describe()["agentVariablesRemoved"],
            json!(["NO_COLOR", "CLAUDECODE"])
        );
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

    /// Windows: the job's process ids start one usize in on 64-bit (two u32 counts), not two; reading them
    /// from the second usize skipped the first process and read one empty slot.
    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn the_job_list_ids_start_after_its_two_counts() {
        use windows::Win32::System::JobObjects::JOBOBJECT_BASIC_PROCESS_ID_LIST;
        assert_eq!(
            std::mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList),
            std::mem::size_of::<usize>()
        );
    }

    #[test]
    fn the_token_is_not_in_what_is_logged() {
        assert!(!launch(false).describe().to_string().contains("t0k"));
    }

    /// macOS: a program spawned with its responsibility disclaimed runs, in a group of its own, with its
    /// output where it was asked, and its exit is heard.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_disclaimed_spawn_runs_and_its_exit_is_heard() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-harness-disclaim-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("output.txt");
        let heard = Arc::new(Mutex::new(None));
        let into = heard.clone();
        let launch = Launch {
            program: PathBuf::from("/usr/bin/true"),
            output: Some(out.clone()),
            disclaim: true,
            env: Vec::new(),
            remove_env: Vec::new(),
            ..launch(true)
        };
        let process = Process::start(&launch, move |code, _| *lock(&into) = Some(code)).unwrap();
        assert!(process.wait(Duration::from_secs(10)));
        assert!((0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            *lock(&heard) == Some(Some(0))
        }));
        assert!(out.is_file());
        // Only the folder this test made, which holds what it wrote.
        if out.is_file() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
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
        let child = crate::spawn::helper(program).args(args).spawn().unwrap();
        let pid = child.id();
        let process = Process::watch(Running::Child(child), pid, move |code, _| {
            *lock(&into) = Some(code)
        });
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
