//! The soak run (reference/designs/soak-test.md): Termpaper started from a scratch profile, unfocused,
//! with three windows, each running its loop (soak.json) on a thread of its own as fast as it can; a
//! sampler every few minutes, with the loops parked at their cycle's end so that its CPU reading is an
//! idle one; a report at the first report's time, then at each report's, and at the end; and a watchdog
//! that stops the run on a crash (Termpaper's exit, a window of the test gone) or a hang (Termpaper or a
//! window's page not answering, a loop making no progress), and on an early stop (Finish in the harness's
//! window, a STOP file in the run's folder, or SIGINT/SIGTERM on Linux and macOS). Whatever ends it, the
//! last report says what was collected, and the harness exits with 1 when it failed.

use super::analysis::{self, ErrorCount, LoopInfo, RunInfo, Thresholds};
use super::config::{LoopPlan, SoakCommand, SoakConfig};
use super::programs::{self, Media};
use super::sample::{self, Cycles, Renderer, Sample};
use crate::checklist::{self, Platform};
use crate::layout;
use crate::results::{self, Results};
use crate::runner;
use crate::server::{Link, Sink};
use crate::termpaper::{self, Launch, Process};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::Emitter;
use termpaper_harness_protocol::Bounds;

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How the run is timed: minutes, so a short run can be made (scripts/soak.ps1 -Minutes 6 -SampleMinutes 1).
#[derive(Clone, Debug)]
pub struct Options {
    pub config: PathBuf,
    pub minutes: f64,
    pub sample_min: f64,
    pub first_report_min: f64,
    pub report_min: f64,
    pub warmup_min: f64,
}

/// How long a page or Termpaper may not answer before the run counts it hung.
const HANG_AFTER: Duration = Duration::from_secs(180);
/// How long a loop may finish no cycle (its parked time aside) before it counts as hung.
const STALL_AFTER: Duration = Duration::from_secs(15 * 60);
/// How long the sampler waits for every loop to park at its cycle's end.
const PARK_WAIT: Duration = Duration::from_secs(180);
/// How often the watchdog looks, and how long each of its questions may take.
const WATCH_EVERY: Duration = Duration::from_secs(10);
const PROBE_WAIT: Duration = Duration::from_secs(20);
/// How long a window of the test may be gone (its page not ready) before it counts as lost.
const WINDOW_GONE_AFTER: Duration = Duration::from_secs(60);
/// How long the loops have to end, at the end, before the last sample is taken without them parked.
const LOOPS_END_WAIT: Duration = Duration::from_secs(90);

/// The finished run's exit status: 0 passed, 1 failed; -1 before it has finished (lib.rs exits with it).
pub static EXIT: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(-1);

/// SIGINT or SIGTERM was heard (Linux, macOS): the run stops early, writing its report.
static INTERRUPTED: AtomicBool = AtomicBool::new(false);

/// The first SIGINT or SIGTERM asks the run to end early, with its report; a second one ends the harness
/// at once (its default), as a second Ctrl+C does.
#[cfg(unix)]
fn hear_interrupts() {
    extern "C" fn heard(signal: libc::c_int) {
        if INTERRUPTED.swap(true, Ordering::SeqCst) {
            // SAFETY: signal and raise are async-signal-safe.
            unsafe {
                libc::signal(signal, libc::SIG_DFL);
                libc::raise(signal);
            }
        }
    }
    // SAFETY: `heard` is an extern "C" handler that only touches an atomic and async-signal-safe calls.
    unsafe {
        libc::signal(libc::SIGINT, heard as *const () as libc::sighandler_t);
        libc::signal(libc::SIGTERM, heard as *const () as libc::sighandler_t);
    }
}

#[cfg(not(unix))]
fn hear_interrupts() {}

/// Why the run ends.
#[derive(Clone, Debug)]
struct Stop {
    /// finished, stopped, crashed, hung, failed or focused (RunInfo's state; focused: macOS, a window of
    /// the run took the focus).
    state: &'static str,
    reason: String,
    at_min: f64,
    ended: String,
}

#[derive(Default)]
struct Ctl {
    /// The sampler asks the loops to park at their cycle's end.
    pause: bool,
    parked: HashSet<String>,
    /// The loops running.
    running: HashSet<String>,
    /// When each loop last finished a cycle (or was resumed).
    progress: HashMap<String, Instant>,
    stop: Option<Stop>,
    /// An end asked for (its time up, Finish, the STOP file, an interrupt): the loops park at their
    /// cycle's end for a last idle sample before they stop.
    ending: Option<(&'static str, String)>,
}

/// A loop's counts, shared with the reports, the watchdog and the window.
#[derive(Default, Clone)]
struct LoopShared {
    id: String,
    title: String,
    window: String,
    ok: u64,
    failed: u64,
    cycle_secs: f64,
    last_cycle_s: Option<f64>,
    errors: Vec<ErrorCount>,
    last_error: Option<String>,
    /// The command it is in.
    current: String,
}

/// What a loop's commands are filled in with.
struct LoopRun {
    index: usize,
    plan: LoopPlan,
    label: String,
    cycle: u64,
    /// The window its cycle opened ({{opened}}), until it closes it.
    opened: Option<String>,
}

impl LoopRun {
    fn tag(&self) -> String {
        format!("{}-c{}", self.plan.id, self.cycle)
    }
}

/// What the whole run knows of the machine (setup's findings).
#[derive(Default, Clone)]
struct Here {
    shell: String,
    fullscreen: Option<String>,
    files: PathBuf,
    soak_dir: PathBuf,
    /// The programs' venv's Python and their media, where the plan has programs (programs.rs).
    python: Option<PathBuf>,
    media: Media,
}

pub struct Soak {
    opts: Options,
    config: SoakConfig,
    platform: Platform,
    pub label: String,
    stamp: String,
    dir: PathBuf,
    results: Arc<Mutex<Results>>,
    link: Arc<Link>,
    launch: Launch,
    tiles: [Bounds; 3],
    pub harness_bounds: Bounds,
    keep_profile: bool,
    given_profile: bool,
    process: Mutex<Option<Process>>,
    last_pid: Mutex<Option<u32>>,
    /// The times an app of the run came to the front by the user's hand (macOS): warnings.
    front_notes: Mutex<Vec<String>>,
    /// When Termpaper was started (a second early), for the sampler's look at what a crash left.
    last_started: Mutex<Option<SystemTime>>,
    /// Set while the harness itself stops Termpaper (setup's restart, the end): no crash.
    stopping_termpaper: Arc<AtomicBool>,
    /// Termpaper's exit, as its watcher told it.
    exited: Arc<Mutex<Option<String>>>,
    ctl: Mutex<Ctl>,
    changed: Condvar,
    loops: Mutex<Vec<LoopShared>>,
    samples: Mutex<Vec<Sample>>,
    here: Mutex<Here>,
    /// The next of the plan's programs, across the loops: each window runs all of them over the run.
    next_program: AtomicU64,
    /// A window could not trim its engine's memory before a sample: said once.
    trim_failed: AtomicBool,
    started: Instant,
    started_wall: SystemTime,
    app: Arc<OnceLock<tauri::AppHandle>>,
    /// The last report's verdict and findings, for the window.
    last_report: Mutex<Option<Value>>,
    phase: Mutex<String>,
    finished: Mutex<bool>,
    /// Termpaper's log lines heard (they are in termpaper.log, not in log.jsonl).
    log_lines: Arc<AtomicU64>,
}

/// A loop's error kind: its text with the numbers (cycles, ids, times) made one.
fn kind_of(error: &str) -> String {
    // What the screen showed is the instance's, not the kind's.
    let error = error.split("; the screen ends:").next().unwrap_or(error);
    let mut out = String::new();
    let mut in_number = false;
    for c in error.chars() {
        if c.is_ascii_digit() {
            if !in_number {
                out.push('#');
            }
            in_number = true;
        } else {
            in_number = false;
            out.push(c);
        }
    }
    out.chars().take(240).collect()
}

/// The command line that opens the full-screen program on the workload's file. less is told the file is
/// UTF-8 (LESSCHARSET): started by LaunchServices on the Mac the shell has no locale, and less then takes
/// the file's wide characters for a binary file's and asks whether to show it, which no cycle answers
/// (the 1-hour run of 2026-11-12: every cycle of windows 1 and 3 failed there).
fn fullscreen_command(windows: bool, program: &str, file: &str) -> String {
    if windows {
        format!("$env:TERM='xterm-256color'; $env:LESSCHARSET='utf-8'; & '{program}' '{file}'")
    } else {
        format!("LESSCHARSET=utf-8 '{program}' '{file}'")
    }
}

/// How long a lone Esc is left before the next key, so the two are not read as Alt and that key.
const ESC_ALONE: Duration = Duration::from_millis(300);

/// How long a program that shows a page is given to make one before it is quit (`program`).
const PAGE_WAIT: Duration = Duration::from_secs(15);

/// How long a pane is left at its shell's new prompt before anything is typed (`exec`).
const PROMPT_SETTLE: Duration = Duration::from_millis(1000);

/// The prompt of the run's shell, as a regular expression over a pane's text (multi-line): PowerShell's
/// `PS C:\path>`, a POSIX shell's ending in `$` or `#`.
fn prompt_pattern(shell: &str) -> &'static str {
    if super::programs::is_powershell(shell) {
        r"^PS [^\n]*>\s*$"
    } else {
        r"[$#]\s*$"
    }
}

/// Whether `method` is answered by a window's page (which `window` names).
fn page_method(method: &str) -> bool {
    ["ui.", "pane.", "tab.", "settings."]
        .iter()
        .any(|p| method.starts_with(p))
        || matches!(
            method,
            "titlebar.metrics" | "window.new" | "app.shells" | "renderer.health"
        )
}

impl Soak {
    pub fn new(
        opts: Options,
        args: &crate::Args,
        termpaper_program: &Path,
        app: Arc<OnceLock<tauri::AppHandle>>,
        area: Option<(f64, f64, f64, f64)>,
    ) -> Result<Arc<Soak>, String> {
        let config = SoakConfig::load(&opts.config)?;
        let platform = Platform::here();
        let label = crate::platform_label(args.platform.as_deref(), &platform);
        let stamp = results::stamp(SystemTime::now());
        let dir = args.results.join(&label).join(&config.name).join(&stamp);
        let results = Arc::new(Mutex::new(Results::create(&dir)?));
        let log_lines = Arc::new(AtomicU64::new(0));
        let sink: Sink = {
            let results = results.clone();
            let app = app.clone();
            let lines = log_lines.clone();
            Arc::new(move |kind: &str, fields: Value| {
                // Termpaper's log lines are in its termpaper.log (copied at the end): over a day they are
                // counted here, not kept twice.
                if kind == "termpaper.log" {
                    lines.fetch_add(1, Ordering::Relaxed);
                } else {
                    lock(&results).event(kind, fields.clone());
                }
                if let Some(app) = app.get() {
                    let _ = app.emit("harness-event", json!({ "type": kind, "fields": fields }));
                }
            })
        };
        let link = Link::listen(
            sink,
            json!({ "check": config.name, "run": dir.to_string_lossy() }),
        )?;
        let (harness_bounds, tiles) =
            layout::soak_tiles(area.unwrap_or((0.0, 0.0, 1920.0, 1040.0)));
        let profile = args.profile.clone().unwrap_or_else(|| {
            std::env::temp_dir().join(format!("termpaper-harness-{}-{label}-{stamp}", config.name))
        });
        let launch = Launch {
            program: std::path::absolute(termpaper_program)
                .unwrap_or_else(|_| termpaper_program.to_path_buf()),
            profile: std::path::absolute(&profile).unwrap_or(profile),
            url: link.url.clone(),
            token: link.token.clone(),
            bounds: tiles[0],
            // A soak has no one at it: nothing of it takes the focus.
            unfocused: true,
            output: Some(dir.join("termpaper-output.txt")),
            disclaim: true,
            env: Vec::new(),
            remove_env: crate::agent_env::own(),
        };
        let loops = config
            .loops
            .iter()
            .map(|l| LoopShared {
                id: l.id.clone(),
                title: l.title.clone(),
                ..LoopShared::default()
            })
            .collect();
        let soak = Arc::new(Soak {
            opts,
            config,
            platform,
            label,
            stamp,
            dir,
            results,
            link,
            launch,
            tiles,
            harness_bounds,
            keep_profile: args.keep_profile,
            given_profile: args.profile.is_some(),
            process: Mutex::new(None),
            last_pid: Mutex::new(None),
            front_notes: Mutex::new(Vec::new()),
            last_started: Mutex::new(None),
            stopping_termpaper: Arc::new(AtomicBool::new(false)),
            exited: Arc::new(Mutex::new(None)),
            ctl: Mutex::new(Ctl::default()),
            changed: Condvar::new(),
            loops: Mutex::new(loops),
            samples: Mutex::new(Vec::new()),
            here: Mutex::new(Here::default()),
            next_program: AtomicU64::new(0),
            trim_failed: AtomicBool::new(false),
            started: Instant::now(),
            started_wall: SystemTime::now(),
            app,
            last_report: Mutex::new(None),
            phase: Mutex::new("setup".into()),
            finished: Mutex::new(false),
            log_lines,
        });
        soak.event(
            "run.start",
            json!({
                "soak": soak.config.name, "soakFile": soak.opts.config.to_string_lossy(), "title": soak.config.title,
                "platform": soak.label, "os": soak.platform.os, "wsl": soak.platform.wsl,
                "harness": env!("CARGO_PKG_VERSION"), "minutes": soak.opts.minutes, "sampleMinutes": soak.opts.sample_min,
                "firstReportMinutes": soak.opts.first_report_min, "reportMinutes": soak.opts.report_min,
                "warmupMinutes": soak.opts.warmup_min,
            }),
        );
        Ok(soak)
    }

    fn event(&self, kind: &str, fields: Value) {
        lock(&self.results).event(kind, fields);
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn title(&self) -> &str {
        &self.config.title
    }

    fn minutes(&self) -> f64 {
        self.started.elapsed().as_secs_f64() / 60.0
    }

    /// Starts the run on a thread of its own.
    pub fn start(self: &Arc<Self>) {
        hear_interrupts();
        let soak = self.clone();
        if !self.spawn("soak", move || soak.run()) {
            self.end(false);
        }
    }

    /// `f` on a thread named `name`; whether it started. A thread that cannot start fails the run.
    fn spawn(&self, name: &str, f: impl FnOnce() + Send + 'static) -> bool {
        match std::thread::Builder::new().name(name.into()).spawn(f) {
            Ok(_) => true,
            Err(e) => {
                self.stop("failed", format!("the {name} thread did not start: {e}"));
                false
            }
        }
    }

    // --- Stopping ------------------------------------------------------------------------------------

    /// Ends the run for `reason`, unless something has already: the first reason is the one kept.
    fn stop(&self, state: &'static str, reason: impl Into<String>) {
        let mut ctl = lock(&self.ctl);
        if ctl.stop.is_none() {
            let reason = reason.into();
            let at_min = self.minutes();
            self.event(
                "soak.stop",
                json!({ "state": state, "reason": reason, "atMin": at_min }),
            );
            ctl.stop = Some(Stop {
                state,
                reason,
                at_min,
                ended: results::timestamp(SystemTime::now()),
            });
        }
        drop(ctl);
        self.changed.notify_all();
    }

    fn stopping(&self) -> bool {
        lock(&self.ctl).stop.is_some()
    }

    /// Finish in the harness's window: the run stops early, writing its report.
    pub fn stop_early(&self, why: &str) {
        self.request_end("stopped", why);
    }

    /// Asks the run to end once its loops have parked for a last sample.
    fn request_end(&self, state: &'static str, reason: impl Into<String>) {
        let mut ctl = lock(&self.ctl);
        if ctl.ending.is_none() {
            ctl.ending = Some((state, reason.into()));
        }
        drop(ctl);
        self.changed.notify_all();
    }

    /// The sampler's wait: up to `d`, or less if the run stops or an end is asked for; whether so.
    fn wait_turn(&self, d: Duration) -> bool {
        let until = Instant::now() + d;
        let mut ctl = lock(&self.ctl);
        while ctl.stop.is_none() && ctl.ending.is_none() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            ctl = self
                .changed
                .wait_timeout(ctl, left)
                .unwrap_or_else(|p| p.into_inner())
                .0;
        }
        ctl.stop.is_some() || ctl.ending.is_some()
    }

    /// Waits up to `d`, or less if the run stops; whether it is stopping.
    fn sleep(&self, d: Duration) -> bool {
        let until = Instant::now() + d;
        let mut ctl = lock(&self.ctl);
        while ctl.stop.is_none() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            ctl = self
                .changed
                .wait_timeout(ctl, left)
                .unwrap_or_else(|p| p.into_inner())
                .0;
        }
        ctl.stop.is_some()
    }

    // --- Termpaper -----------------------------------------------------------------------------------

    fn start_termpaper(&self) -> Result<u32, String> {
        self.link.reset();
        let results = self.results.clone();
        let exited = self.exited.clone();
        let ours = self.stopping_termpaper.clone();
        let started = Instant::now();
        let process = Process::start(&self.launch, move |code, signal| {
            let fields = json!({ "code": code, "signal": signal });
            lock(&results).event("termpaper.exited", fields);
            if !ours.load(Ordering::SeqCst) {
                *lock(&exited) = Some(format!(
                    "Termpaper exited by itself ({}) {} min after its start",
                    match (code, signal) {
                        (_, Some(s)) => format!("signal {s}"),
                        (Some(c), _) => format!("code {c}"),
                        _ => "no status".into(),
                    },
                    (started.elapsed().as_secs_f64() / 60.0).round()
                ));
            }
        })?;
        let pid = process.pid;
        *lock(&self.last_pid) = Some(pid);
        *lock(&self.last_started) = Some(SystemTime::now() - Duration::from_secs(1));
        let mut started_event = self.launch.describe();
        started_event["pid"] = json!(pid);
        self.event("termpaper.start", started_event);
        *lock(&self.process) = Some(process);
        Ok(pid)
    }

    fn stop_termpaper(&self) {
        self.stopping_termpaper.store(true, Ordering::SeqCst);
        let Some(process) = lock(&self.process).take() else {
            return;
        };
        if process.running() {
            let asked = self
                .link
                .request("app.quit", json!({}), Duration::from_secs(5));
            let quit = process.wait(Duration::from_secs(15));
            if !quit {
                process.kill();
                process.wait(Duration::from_secs(5));
            }
            let settled = process.settle(Duration::from_secs(10));
            if !settled {
                process.kill();
            }
            self.event("termpaper.stop", json!({ "asked": asked.is_ok(), "quit": quit, "settled": settled, "pid": process.pid }));
        }
    }

    /// Termpaper's pid, also once it has gone: a crash's sample lists what is left of its run.
    fn last_pid(&self) -> Option<u32> {
        *lock(&self.last_pid)
    }

    fn pid(&self) -> Option<u32> {
        lock(&self.process)
            .as_ref()
            .filter(|p| p.running())
            .map(|p| p.pid)
    }

    fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        self.link
            .request(method, params, timeout)
            .map_err(|e| e.message)
    }

    /// A new window from `from`'s page in the run's shell: its label, once its page listens.
    fn open_window(&self, from: &str) -> Result<String, String> {
        // The loops' own windows are never the new one, should one of their pages say it is ready again.
        let mut before: HashSet<String> = self.link.ready().into_iter().collect();
        before.extend(lock(&self.loops).iter().map(|l| l.window.clone()));
        let shell = lock(&self.here).shell.clone();
        self.call(
            "window.new",
            json!({ "window": from, "shell": shell }),
            Duration::from_secs(30),
        )?;
        let until = Instant::now() + Duration::from_secs(60);
        loop {
            if let Some(label) = self.link.ready().into_iter().find(|l| !before.contains(l)) {
                return Ok(label);
            }
            if Instant::now() >= until {
                // One that comes later belongs to no one: closed when it does, or it would stay.
                let late = Instant::now() + Duration::from_secs(30);
                while Instant::now() < late {
                    if let Some(label) = self.link.ready().into_iter().find(|l| !before.contains(l))
                    {
                        let _ = self.call(
                            "window.close",
                            json!({ "window": label }),
                            runner::COMMAND_WAIT,
                        );
                        return Err(format!("no new window's page was ready in 60 s ({label} came later, and was closed)"));
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
                return Err("no new window's page was ready in 90 s".into());
            }
            if self.sleep(Duration::from_millis(100)) {
                return Err("stopping".into());
            }
        }
    }

    // --- The run -------------------------------------------------------------------------------------

    fn set_phase(&self, phase: &str) {
        *lock(&self.phase) = phase.into();
        self.status();
    }

    fn run(self: Arc<Self>) {
        let awake = Awake::hold(&self);
        // macOS: the frontmost app watched from before Termpaper's first start, the harness's too; and
        // what was done to keep both from coming to the front, said once.
        #[cfg(target_os = "macos")]
        {
            self.event(
                "soak.activation",
                json!({
                    "harness": "open -g; accessory app",
                    "termpaper": "accessory app; spawned with its responsibility disclaimed",
                    "activateIgnoringOtherApps": "off in both: neither activates itself as it finishes launching (tauri 2.12's Builder::activate_ignoring_other_apps(false)); the frontmost watch says if either came to the front",
                }),
            );
            let soak = self.clone();
            self.spawn("soak-front", move || soak.watch_front());
        }
        let labels = match self.setup() {
            Ok(labels) => labels,
            Err(e) if INTERRUPTED.load(Ordering::SeqCst) => {
                self.stop(
                    "stopped",
                    format!("interrupted (SIGINT or SIGTERM) during the setup: {e}"),
                );
                self.end(false);
                drop(awake);
                return;
            }
            Err(e) => {
                self.event("soak.setup.failed", json!({ "error": e }));
                self.stop("failed", e);
                self.end(false);
                drop(awake);
                return;
            }
        };
        self.set_phase("baseline");
        self.take_sample("baseline", true);
        self.set_phase("running");
        for (i, label) in labels.into_iter().enumerate() {
            let soak = self.clone();
            let id = self.config.loops[i].id.clone();
            {
                let mut ctl = lock(&self.ctl);
                ctl.running.insert(id.clone());
                ctl.progress.insert(id.clone(), Instant::now());
            }
            if !self.spawn(&format!("soak-{id}"), move || soak.run_loop(i, label)) {
                lock(&self.ctl).running.remove(&id);
            }
        }
        {
            let soak = self.clone();
            self.spawn("soak-watch", move || soak.watch());
        }
        let every = Duration::from_secs_f64(self.opts.sample_min * 60.0);
        let end = self.started + Duration::from_secs_f64(self.opts.minutes * 60.0);
        let mut next_sample = Instant::now() + every;
        let mut next_report =
            self.started + Duration::from_secs_f64(self.opts.first_report_min * 60.0);
        loop {
            let wake = next_sample.min(end);
            if self.wait_turn(wake.saturating_duration_since(Instant::now())) {
                break;
            }
            if Instant::now() >= end {
                self.request_end("finished", format!("its {} min were up", self.opts.minutes));
                break;
            }
            self.take_sample("interval", true);
            next_sample += every;
            if next_sample < Instant::now() {
                next_sample = Instant::now() + every;
            }
            if Instant::now() >= next_report && !self.stopping() {
                self.write_report();
                next_report += Duration::from_secs_f64(self.opts.report_min * 60.0);
            }
        }
        // An end asked for: the loops park at their cycle's end for the last sample, idle and in the
        // same state as every other, then stop.
        let ending = lock(&self.ctl).ending.clone();
        let mut sampled = false;
        if let Some((state, reason)) = ending {
            if !self.stopping() {
                self.set_phase("ending: parking the loops for the last sample");
                sampled = self.take_sample("final", true).is_some();
                self.stop(state, reason);
            }
        }
        self.end(sampled);
        drop(awake);
    }

    /// The end, whatever made it: the evidence or a last sample, the last report, Termpaper stopped, the
    /// harness gone with 0 (passed) or 1.
    fn end(&self, sampled: bool) {
        self.set_phase("stopping");
        let stop = lock(&self.ctl).stop.clone();
        let state = stop.as_ref().map_or("stopped", |s| s.state);
        match state {
            // Termpaper's processes as they are now, beside the last sample (a hang's are still there).
            "crashed" | "hung" => {
                self.take_sample(if state == "crashed" { "crash" } else { "hang" }, false);
                if state == "hung" {
                    self.hang_stacks();
                }
            }
            "failed" => {}
            _ => {
                // The loops end at their next command; then the last sample, idle.
                let until = Instant::now() + LOOPS_END_WAIT;
                let mut ctl = lock(&self.ctl);
                while !ctl.running.is_empty() && Instant::now() < until {
                    ctl = self
                        .changed
                        .wait_timeout(ctl, Duration::from_millis(500))
                        .unwrap_or_else(|p| p.into_inner())
                        .0;
                }
                let ended = ctl.running.is_empty();
                drop(ctl);
                if self.pid().is_some() && !sampled {
                    self.take_sample("final", ended);
                }
            }
        }
        let passed = self.finish();
        self.set_phase("done");
        if let Some(app) = self.app.get() {
            let app = app.clone();
            std::thread::spawn(move || {
                // A moment for the window to show where the report is.
                std::thread::sleep(Duration::from_secs(3));
                app.exit(if passed { 0 } else { 1 });
            });
        }
    }

    /// A hang's evidence: every thread's stack in Termpaper and its web processes, as they are stuck
    /// (Linux: gdb, where it may attach, as under WSL; macOS: sample), into hang-stacks.txt.
    fn hang_stacks(&self) {
        use std::fmt::Write as _;
        let Some(root) = self.pid() else { return };
        #[cfg_attr(windows, allow(unused_mut))]
        let mut pids = vec![root];
        #[cfg(target_os = "linux")]
        if let Ok(out) = crate::spawn::helper("pgrep")
            .args(["-P", &root.to_string()])
            .output()
        {
            pids.extend(
                String::from_utf8_lossy(&out.stdout)
                    .split_whitespace()
                    .filter_map(|p| p.parse::<u32>().ok()),
            );
        }
        #[cfg(target_os = "macos")]
        if let Ok(out) = crate::spawn::helper("pgrep")
            .args(["-f", "com.apple.WebKit.WebContent"])
            .output()
        {
            pids.extend(
                String::from_utf8_lossy(&out.stdout)
                    .split_whitespace()
                    .filter_map(|p| p.parse::<u32>().ok()),
            );
        }
        let mut text = String::new();
        for pid in pids {
            #[cfg(target_os = "linux")]
            let out = crate::spawn::helper("timeout")
                .args([
                    "60",
                    "gdb",
                    "-p",
                    &pid.to_string(),
                    "-batch",
                    "-nx",
                    "-ex",
                    "thread apply all bt 40",
                ])
                .output();
            #[cfg(target_os = "macos")]
            let out = crate::spawn::helper("sample")
                .args([&pid.to_string(), "3"])
                .output();
            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            let out: std::io::Result<std::process::Output> =
                Err(std::io::Error::other("no stack tool here"));
            match out {
                Ok(o) => {
                    let _ = writeln!(
                        text,
                        "==== {pid}
{}{}",
                        String::from_utf8_lossy(&o.stdout),
                        String::from_utf8_lossy(&o.stderr)
                    );
                }
                Err(e) => {
                    let _ = writeln!(text, "==== {pid}: {e}");
                }
            }
        }
        let _ = lock(&self.results).write("hang-stacks.txt", &text);
    }

    /// The last report, Termpaper stopped, its log copied, the profile removed (kept after a crash or a
    /// hang, as evidence): once. Whether the run passed.
    pub fn finish(&self) -> bool {
        let mut finished = lock(&self.finished);
        if *finished {
            return lock(&self.last_report)
                .as_ref()
                .is_some_and(|r| r["passed"] == json!(true));
        }
        *finished = true;
        if !self.stopping() {
            self.stop("stopped", "the harness was closed");
        }
        let passed = self.write_report();
        self.stop_termpaper();
        let log = termpaper::log_of(&self.launch.profile);
        let copied = lock(&self.results).copy(&log, "termpaper.log");
        // The lines before Termpaper last moved its log aside (at 1 MB), when it did.
        let old = log.with_file_name("termpaper.log.old");
        if old.exists() {
            let _ = lock(&self.results).copy(&old, "termpaper.log.old");
        }
        let state = lock(&self.ctl).stop.as_ref().map_or("stopped", |s| s.state);
        let profile = if matches!(state, "crashed" | "hung") {
            format!("kept as evidence: {}", self.launch.profile.display())
        } else {
            self.remove_profile()
        };
        self.event("run.end", json!({ "termpaperLog": copied.err(), "profile": profile, "passed": passed, "logLines": self.log_lines.load(Ordering::Relaxed) }));
        EXIT.store(if passed { 0 } else { 1 }, Ordering::SeqCst);
        passed
    }

    fn remove_profile(&self) -> String {
        let profile = &self.launch.profile;
        if self.given_profile || self.keep_profile {
            return format!("kept: {}", profile.display());
        }
        let ours = profile.parent() == Some(std::env::temp_dir().as_path())
            && profile
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("termpaper-harness-"));
        let holds = std::fs::read_dir(profile).is_ok_and(|mut d| d.next().is_some());
        if !ours || !profile.is_absolute() || !holds {
            return format!(
                "kept (not the harness's own, or empty): {}",
                profile.display()
            );
        }
        for _ in 0..20 {
            if std::fs::remove_dir_all(profile).is_ok() || !profile.exists() {
                return format!("removed: {}", profile.display());
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        format!("not removed (in use): {}", profile.display())
    }

    /// Termpaper from a scratch profile in the run's shell, with no launch window, and the windows the
    /// loops run in: their labels, in the loops' order.
    fn setup(&self) -> Result<Vec<String>, String> {
        let soak_dir = std::path::absolute(&self.opts.config)
            .map_err(|e| e.to_string())?
            .parent()
            .ok_or("the soak plan has no folder")?
            .to_path_buf();
        let files = self.launch.profile.join("soak-files");
        std::fs::create_dir_all(&files).map_err(|e| format!("{}: {e}", files.display()))?;
        for path in [&soak_dir, &files] {
            if path.to_string_lossy().contains('\'') {
                return Err(format!(
                    "{}: a path with ' in it cannot be given to the shell",
                    path.display()
                ));
            }
        }
        let interrupted = || {
            if INTERRUPTED.load(Ordering::SeqCst) {
                Err("interrupted".to_string())
            } else {
                Ok(())
            }
        };
        // The protocol programs' venv and media, before Termpaper starts: a setup that cannot run them fails.
        let (python, media) = if self.config.programs.is_empty() {
            (None, Media::default())
        } else {
            let bases: Vec<String> = SoakConfig::choices(&self.config.python, &self.platform)
                .filter_map(|c| c.program.clone())
                .collect();
            let (python, media) = programs::prepare(
                &soak_dir,
                &files,
                &bases,
                self.platform.os == "windows",
                &self.label,
            )
            .map_err(|e| format!("the programs' venv: {e}"))?;
            self.event(
                "soak.programs",
                json!({ "python": python, "picture": media.picture, "clip": media.clip, "count": programs::here(&self.config.programs, &self.platform).len() }),
            );
            (Some(python), media)
        };
        self.start_termpaper()?;
        if !self.link.wait_ready("main", runner::READY_WAIT) {
            return Err("Termpaper's main window's page was not ready in 60 s".into());
        }
        interrupted()?;
        // The shell: the first the plan names here that Termpaper lists.
        let shells = self.call("app.shells", json!({}), runner::COMMAND_WAIT)?;
        let listed: Vec<String> = shells
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| s["path"].as_str().map(str::to_string))
            .collect();
        let shell = SoakConfig::choices(&self.config.shells, &self.platform)
            .filter_map(|c| regex::Regex::new(c.path.as_deref()?).ok())
            .find_map(|re| listed.iter().find(|p| re.is_match(p)).cloned())
            .ok_or_else(|| {
                format!(
                    "none of the shells listed is the plan's for {}: {listed:?}",
                    self.label
                )
            })?;
        self.call(
            "settings.set",
            json!({ "key": "showLaunchWindow", "value": false }),
            runner::COMMAND_WAIT,
        )?;
        self.call(
            "settings.set",
            json!({ "key": "defaultShell", "value": shell }),
            runner::COMMAND_WAIT,
        )?;
        if python.is_some() {
            // The programs' content shows with no consent bar to answer, and every window starts muted:
            // their sound is played into muted windows, never heard.
            for (key, value) in [
                ("allowPageContent", json!("always")),
                ("windowAudioStartsMuted", json!(true)),
            ] {
                self.call(
                    "settings.set",
                    json!({ "key": key, "value": value }),
                    runner::COMMAND_WAIT,
                )?;
            }
        }
        // Started again so that it opens straight in that shell, without its launch window.
        self.stop_termpaper();
        std::thread::sleep(Duration::from_secs(2));
        self.stopping_termpaper.store(false, Ordering::SeqCst);
        interrupted()?;
        self.start_termpaper()?;
        if !self.link.wait_ready("main", runner::READY_WAIT) {
            return Err(
                "Termpaper's main window's page was not ready in 60 s, at its second start".into(),
            );
        }
        interrupted()?;
        // The settings it was given must have survived the restart: run 6 on WSL lost
        // alwaysAllowContent (allowPageContent's old key; written after Termpaper was stopped), and every program then waited on its
        // consent prompt, every cycle of the hour failing. Said now, at the start, instead.
        let settings = self.call("settings.get", json!({}), runner::COMMAND_WAIT)?;
        let mut wanted = vec![
            ("showLaunchWindow", json!(false)),
            ("defaultShell", json!(shell)),
        ];
        if python.is_some() {
            wanted.push(("allowPageContent", json!("always")));
            wanted.push(("windowAudioStartsMuted", json!(true)));
        }
        let lost: Vec<String> = wanted
            .iter()
            .filter(|(k, v)| settings.get(*k) != Some(v))
            .map(|(k, v)| {
                format!(
                    "{k} {} (asked {v})",
                    settings.get(*k).unwrap_or(&Value::Null)
                )
            })
            .collect();
        if !lost.is_empty() {
            return Err(format!(
                "Termpaper's settings did not survive its restart: {}",
                lost.join(", ")
            ));
        }
        self.call(
            "pane.waitFor",
            json!({ "pattern": prompt_pattern(&shell), "timeoutMs": 30000 }),
            Duration::from_secs(45),
        )?;
        let fullscreen = SoakConfig::choices(&self.config.fullscreen, &self.platform)
            .filter_map(|c| c.program.clone())
            .find_map(|program| {
                self.call(
                    "app.which",
                    json!({ "program": program }),
                    runner::COMMAND_WAIT,
                )
                .ok()
                .and_then(|v| v["path"].as_str().map(str::to_string))
            });
        *lock(&self.here) = Here {
            shell: shell.clone(),
            fullscreen: fullscreen.clone(),
            files,
            soak_dir,
            python,
            media,
        };
        self.event(
            "soak.setup",
            json!({ "shell": shell, "fullscreen": fullscreen }),
        );
        let mut labels = Vec::new();
        let mut tile = 1;
        for plan in &self.config.loops {
            if plan.window == "main" {
                labels.push("main".to_string());
                continue;
            }
            interrupted()?;
            let label = self.open_window("main")?;
            self.call(
                "pane.waitFor",
                json!({ "window": label, "pattern": prompt_pattern(&shell), "timeoutMs": 30000 }),
                Duration::from_secs(45),
            )?;
            // Beside the main one where the platform places windows (not on Wayland without KWin).
            if let Some(b) = self.tiles.get(tile) {
                let placed = self.call(
                    "window.move",
                    json!({ "window": label, "x": b.x, "y": b.y, "width": b.width, "height": b.height }),
                    runner::COMMAND_WAIT,
                );
                if let Err(e) = placed {
                    self.event("soak.place", json!({ "window": label, "error": e }));
                }
            }
            tile += 1;
            labels.push(label);
        }
        let mut shared = lock(&self.loops);
        for (l, label) in shared.iter_mut().zip(&labels) {
            l.window = label.clone();
        }
        Ok(labels)
    }

    // --- The loops -----------------------------------------------------------------------------------

    /// A loop's cycle end: parked while the sampler asks; whether the loop goes on.
    fn park(&self, id: &str) -> bool {
        let mut ctl = lock(&self.ctl);
        ctl.progress.insert(id.to_string(), Instant::now());
        if ctl.pause && ctl.stop.is_none() {
            ctl.parked.insert(id.to_string());
            self.changed.notify_all();
            while ctl.pause && ctl.stop.is_none() {
                ctl = self.changed.wait(ctl).unwrap_or_else(|p| p.into_inner());
            }
            ctl.parked.remove(id);
            ctl.progress.insert(id.to_string(), Instant::now());
        }
        ctl.stop.is_none()
    }

    fn run_loop(&self, index: usize, label: String) {
        let plan = self.config.loops[index].clone();
        let id = plan.id.clone();
        let mut lp = LoopRun {
            index,
            plan,
            label,
            cycle: 0,
            opened: None,
        };
        let setup = lp.plan.setup.clone();
        let set_up = setup.iter().try_for_each(|c| {
            self.exec(&mut lp, c)
                .map(|_| ())
                .map_err(|e| format!("setup: {}: {e}", c.method))
        });
        if let Err(e) = set_up {
            if !self.stopping() {
                self.note_error(index, &e);
            }
        }
        while self.park(&id) {
            lp.cycle += 1;
            let started = Instant::now();
            let outcome = self.cycle(&mut lp);
            let secs = started.elapsed().as_secs_f64();
            if self.stopping() && outcome.is_err() {
                // Cut short by the end, not failed.
                break;
            }
            // Termpaper gone (it crashed, or quit): not the cycle's failure but the run's, which the
            // watchdog records; the loop waits for it rather than spin through cycles it cannot run.
            if outcome
                .as_ref()
                .err()
                .is_some_and(|e| e.contains("not connected") || e.contains("the connection closed"))
            {
                lp.cycle -= 1;
                self.sleep(Duration::from_secs(2));
                continue;
            }
            {
                let mut shared = lock(&self.loops);
                let l = &mut shared[index];
                l.last_cycle_s = Some(secs);
                l.cycle_secs += secs;
                match &outcome {
                    Ok(()) => l.ok += 1,
                    Err(_) => l.failed += 1,
                }
            }
            if let Err(e) = outcome {
                self.note_error(index, &e);
                for c in lp.plan.recover.clone() {
                    if self.stopping() {
                        break;
                    }
                    if let Err(e) = self.exec(&mut lp, &c) {
                        // What failed while recovering is counted once a kind, apart.
                        self.note_error(index, &format!("recovering: {}: {e}", c.method));
                    }
                }
            }
        }
        lock(&self.ctl).running.remove(&id);
        self.changed.notify_all();
    }

    fn note_error(&self, index: usize, error: &str) {
        let minute = self.minutes();
        let kind = kind_of(error);
        let mut shared = lock(&self.loops);
        let l = &mut shared[index];
        l.last_error = Some(error.chars().take(400).collect());
        let count = match l.errors.iter_mut().find(|e| e.message == kind) {
            Some(e) => {
                e.count += 1;
                e.last_min = minute;
                e.count
            }
            None => {
                l.errors.push(ErrorCount {
                    message: kind,
                    count: 1,
                    first_min: minute,
                    last_min: minute,
                });
                1
            }
        };
        l.errors.sort_by_key(|e| std::cmp::Reverse(e.count));
        let id = l.id.clone();
        drop(shared);
        // The first of a kind, then at 10, 100 and 1000: the log stays a day's size.
        if matches!(count, 1 | 10 | 100 | 1000) {
            self.event(
                "soak.error",
                json!({ "loop": id, "count": count, "error": error }),
            );
        }
    }

    fn cycle(&self, lp: &mut LoopRun) -> Result<(), String> {
        for c in lp.plan.cycle.clone() {
            if self.stopping() {
                return Err("stopping".into());
            }
            lock(&self.loops)[lp.index].current = c.method.clone();
            match self.exec(lp, &c) {
                Ok(_) => {}
                Err(e) if c.optional => {
                    self.note_error(lp.index, &format!("{} (optional): {e}", c.method))
                }
                Err(e) => return Err(format!("{}: {e}", c.method)),
            }
        }
        Ok(())
    }

    fn vars(&self, lp: &LoopRun) -> Vec<(&'static str, String)> {
        let here = lock(&self.here);
        let mut vars = vec![
            ("window", lp.label.clone()),
            ("loop", lp.plan.id.clone()),
            ("cycle", lp.cycle.to_string()),
            ("tag", lp.tag()),
            ("shell", here.shell.clone()),
            // The shell's prompt, which a pane is waited for before anything is typed into it: typed
            // while the shell starts, a command's first keys can be lost (Windows PowerShell's
            // "owershell" in proof run 2, 2026-11-12).
            ("prompt", prompt_pattern(&here.shell).to_string()),
            ("run", self.stamp.clone()),
            ("platform", self.label.clone()),
            ("os", self.platform.os.clone()),
        ];
        if let Some(opened) = &lp.opened {
            vars.push(("opened", opened.clone()));
        }
        vars
    }

    /// One command of a loop: Termpaper's (a page's in the loop's window, unless it names another) or the
    /// soak's own; its result, checked against its `expect`.
    fn exec(&self, lp: &mut LoopRun, c: &SoakCommand) -> Result<Value, String> {
        if !c.applies(&self.platform) {
            return Ok(Value::Null);
        }
        if c.when.as_deref() == Some("fullscreen") && lock(&self.here).fullscreen.is_none() {
            return Ok(Value::Null);
        }
        let vars = self.vars(lp);
        let mut params = checklist::interpolate(&c.params, &vars);
        let text = params.to_string();
        if let Some(at) = text.find("{{") {
            return Err(format!(
                "{} has no value here",
                &text[at..text[at..].find("}}").map_or(text.len(), |e| at + e + 2)]
            ));
        }
        if (page_method(&c.method) || c.method.starts_with("soak."))
            && params.get("window").is_none()
        {
            params["window"] = json!(lp.label);
        }
        let result = if c.method.starts_with("soak.") {
            self.soak_method(lp, &c.method, &params)?
        } else {
            let own = params["timeoutMs"].as_u64().map(Duration::from_millis);
            let timeout = c
                .timeout_ms
                .map(Duration::from_millis)
                .unwrap_or_else(|| own.map_or(runner::COMMAND_WAIT, |w| w + runner::COMMAND_GRACE));
            let at = Self::pane_of(&params);
            match self.call(&c.method, params, timeout) {
                Ok(v) => v,
                // A wait on a pane that timed out says what the pane showed.
                Err(e) if c.method == "pane.waitFor" => {
                    return Err(format!("{e}; the screen ends: {}", self.screen_tail(&at)))
                }
                Err(e) => return Err(e),
            }
        };
        // At a shell's new prompt, a moment more before anything is typed: Windows PowerShell shows its
        // prompt before its line editor reads, and the first key typed then is lost ("owershell" in
        // window 2 of the 15-minute run, 2026-11-12, after the prompt was waited for).
        if c.method == "pane.waitFor" && c.params["pattern"] == "{{prompt}}" {
            self.sleep(PROMPT_SETTLE);
        }
        if let Some(expect) = &c.expect {
            let pattern = checklist::interpolate_text(expect, &vars);
            let matched =
                regex::Regex::new(&pattern).is_ok_and(|re| re.is_match(&runner::text_of(&result)));
            if !matched {
                let shown: String = runner::text_of(&result).chars().take(300).collect();
                return Err(format!("the result does not match /{pattern}/: {shown}"));
            }
        }
        Ok(result)
    }

    /// A pane's last three rows with text on its screen, for an error that waited on it.
    fn screen_tail(&self, at: &Value) -> String {
        let screen = self
            .page(at, "pane.text", json!({ "screen": true }))
            .ok()
            .and_then(|v| v["rows"].as_array().cloned())
            .unwrap_or_default();
        let rows: Vec<String> = screen
            .iter()
            .filter_map(|r| r.as_str())
            .filter(|r| !r.trim().is_empty())
            .map(|r| r.chars().take(160).collect())
            .collect();
        rows[rows.len().saturating_sub(3)..].join(" | ")
    }

    /// A pane's address in `params`: its window, and its tab and pane where given.
    fn pane_of(params: &Value) -> Value {
        let mut at = json!({ "window": params["window"] });
        for key in ["tab", "pane"] {
            if !params[key].is_null() {
                at[key] = params[key].clone();
            }
        }
        at
    }

    fn page(&self, at: &Value, method: &str, extra: Value) -> Result<Value, String> {
        let mut params = at.clone();
        if let (Some(p), Value::Object(more)) = (params.as_object_mut(), extra) {
            p.extend(more);
        }
        let own = params["timeoutMs"].as_u64().map(Duration::from_millis);
        self.call(
            method,
            params,
            own.map_or(runner::COMMAND_WAIT, |w| w + runner::COMMAND_GRACE),
        )
        .map_err(|e| format!("{method}: {e}"))
    }

    fn type_text(&self, at: &Value, text: &str) -> Result<(), String> {
        for ch in text.chars() {
            self.page(at, "pane.send", json!({ "text": ch.to_string() }))?;
        }
        Ok(())
    }

    fn soak_method(&self, lp: &mut LoopRun, method: &str, params: &Value) -> Result<Value, String> {
        let window = params["window"].as_str().unwrap_or("main").to_string();
        match method {
            "soak.wait" => {
                self.sleep(Duration::from_millis(params["ms"].as_u64().unwrap_or(1000)));
                Ok(Value::Null)
            }
            "soak.type" => {
                let text = params["text"].as_str().ok_or("text is not a string")?;
                self.type_text(&Self::pane_of(params), text)?;
                Ok(json!({ "typed": text.chars().count() }))
            }
            "soak.openWindow" => {
                let label = self.open_window(&window)?;
                lp.opened = Some(label.clone());
                Ok(json!({ "label": label }))
            }
            "soak.closeWindow" => {
                let Some(label) = lp.opened.take() else {
                    return Ok(Value::Null);
                };
                self.call(
                    "window.close",
                    json!({ "window": label }),
                    runner::COMMAND_WAIT,
                )?;
                let until = Instant::now() + Duration::from_secs(30);
                while self.link.ready().contains(&label) {
                    if Instant::now() >= until {
                        return Err(format!(
                            "window {label} was not gone 30 s after it was closed"
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                Ok(json!({ "closed": label }))
            }
            "soak.closeTabsTo" => {
                let count = params["count"].as_u64().unwrap_or(1) as usize;
                for _ in 0..32 {
                    let state = self.page(&json!({ "window": window }), "ui.state", json!({}))?;
                    let tabs = state["tabs"].as_array().map_or(0, Vec::len);
                    if tabs <= count.max(1) {
                        return Ok(json!({ "tabs": tabs }));
                    }
                    self.page(
                        &json!({ "window": window }),
                        "tab.close",
                        json!({ "tab": tabs - 1 }),
                    )?;
                }
                Err("the tabs did not close".into())
            }
            "soak.closePanesTo" => {
                let count = params["count"].as_u64().unwrap_or(1) as usize;
                let tab = params["tab"].as_u64().unwrap_or(0) as usize;
                for _ in 0..32 {
                    let state = self.page(&json!({ "window": window }), "ui.state", json!({}))?;
                    let panes = state["tabs"][tab]["panes"].as_array().map_or(0, Vec::len);
                    if panes <= count.max(1) {
                        return Ok(json!({ "panes": panes }));
                    }
                    self.page(
                        &json!({ "window": window }),
                        "pane.close",
                        json!({ "tab": tab, "pane": panes - 1 }),
                    )?;
                }
                Err("the panes did not close".into())
            }
            "soak.workload" => self.workload(lp, params),
            "soak.program" => self.program(lp, params),
            other => Err(format!("no method {other}")),
        }
    }

    /// The next of the plan's protocol programs in a pane (programs.rs): started through the runner, sent
    /// its keys, then its quit; it passes on its exit code, its expected text after its start, and a page
    /// of its own where it should make one.
    fn program(&self, lp: &LoopRun, params: &Value) -> Result<Value, String> {
        let at = Self::pane_of(params);
        let here = lock(&self.here).clone();
        let python = here
            .python
            .clone()
            .ok_or("the plan's programs have no venv")?;
        let list = programs::here(&self.config.programs, &self.platform);
        if list.is_empty() {
            return Ok(json!({ "skipped": "no program runs here" }));
        }
        let n = self.next_program.fetch_add(1, Ordering::SeqCst) as usize % list.len();
        let plan = list[n];
        let tag = format!("{}-{}", lp.tag(), plan.id);
        let repo = here
            .soak_dir
            .parent()
            .and_then(Path::parent)
            .ok_or("the soak folder is not in a repository")?;
        let powershell = programs::is_powershell(&here.shell);
        let line = programs::command_line(
            powershell,
            &python,
            &here.soak_dir.join("program.py"),
            &tag,
            &repo.join(&plan.script),
            &programs::arguments(plan, &here.media),
        );
        let fail = |what: String| format!("program {}: {what}", plan.id);
        let made = |r: Result<Value, String>| r.ok().and_then(|v| v["pagesMade"].as_f64());
        let window = json!({ "window": at["window"] });
        let before = made(self.page(&window, "renderer.health", json!({})));
        let text = || -> String {
            self.page(&at, "pane.text", json!({}))
                .ok()
                .and_then(|v| v["text"].as_str().map(str::to_string))
                .unwrap_or_default()
        };
        self.page(&at, "pane.run", json!({ "command": line }))?;
        self.page(
            &at,
            "pane.waitFor",
            json!({ "pattern": format!("soak-program-{tag} start"), "timeoutMs": 30000 }),
        )
        .map_err(|e| {
            fail(format!(
                "it did not start: {e}; the screen ends: {}",
                self.screen_tail(&at)
            ))
        })?;
        let started = Instant::now();
        let ended = |t: &str| programs::exit_code(t, &tag).is_some();
        let until = |ms: u64| {
            let at = started + Duration::from_millis(ms);
            let left = at.saturating_duration_since(Instant::now());
            !left.is_zero() && self.sleep(left)
        };
        for key in &plan.keys {
            if until(key.after_ms) {
                return Err("stopping".into());
            }
            if ended(&text()) {
                break;
            }
            self.page(&at, "pane.send", json!({ "text": key.text }))?;
        }
        if until(plan.run_ms) {
            return Err("stopping".into());
        }
        // A program that shows a page is not quit before it has made one (a busy window answers its
        // handshake late: Windows' imgdrop, quit unshown, 2026-11-13), for PAGE_WAIT at most.
        if plan.page {
            let until = Instant::now() + PAGE_WAIT;
            while Instant::now() < until && !ended(&text()) {
                let now = made(self.page(&window, "renderer.health", json!({})));
                if matches!((before, now), (Some(b), Some(n)) if n > b)
                    || self.sleep(Duration::from_millis(500))
                {
                    break;
                }
            }
        }
        if let Some(quit) = plan.quit.as_deref().filter(|_| !ended(&text())) {
            self.page(&at, "pane.send", json!({ "text": quit }))?;
        }
        let exit_pattern = format!("soak-program-{tag} exit=(-?\\d+)");
        let mut waited = self.page(
            &at,
            "pane.waitFor",
            json!({ "pattern": exit_pattern, "timeoutMs": 30000 }),
        );
        if waited.is_err() {
            // Still running: Ctrl+C, twice, and a last wait.
            for _ in 0..2 {
                let _ = self.page(&at, "pane.send", json!({ "text": "\u{3}" }));
                self.sleep(Duration::from_millis(500));
            }
            waited = self.page(
                &at,
                "pane.waitFor",
                json!({ "pattern": exit_pattern, "timeoutMs": 10000 }),
            );
        }
        let stacks = programs::stacks_path(&tag);
        let waited = waited.map_err(|e| {
            // Where it is stuck: its threads' stacks, written by program.py once it ran past 40 s.
            let dump = std::fs::read_to_string(&stacks)
                .map(|t| programs::last_stacks(&t, 4000))
                .unwrap_or_default();
            fail(format!(
                "it did not end: {e}; the screen ends: {}{}",
                self.screen_tail(&at),
                if dump.is_empty() {
                    String::new()
                } else {
                    format!(" | its stacks: {dump}")
                }
            ))
        })?;
        let _ = std::fs::remove_file(&stacks);
        // The code as the wait saw it: read again later, a pane whose rows collapsed at the prompt (an l=r
        // item's, Linux and macOS) may no longer show its start line (the Linux test machine's resume and sysmon).
        let seen_code = waited["groups"][0]
            .as_str()
            .and_then(|c| c.parse::<i32>().ok());
        // The shell's command line once it has ended: empty, unless a reply meant for the program (an answer
        // to its query, come after it ended) reached the shell as typed input. Cleared either way, so the
        // next command is typed on an empty line.
        self.sleep(Duration::from_millis(1000));
        let left = self
            .page(&at, "pane.text", json!({ "screen": true }))
            .ok()
            .and_then(|v| v["rows"].as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|r| r.as_str().map(str::to_string))
            .rfind(|r| !r.trim().is_empty())
            .and_then(|row| programs::typed_after_prompt(&row, powershell));
        let clear = if powershell { "\u{1b}" } else { "\u{15}" };
        let _ = self.page(&at, "pane.send", json!({ "text": clear }));
        // A lone Esc then the next command's first key at once reads as Alt and that key (PSReadLine under
        // ConPTY: "echo" ran as "cho", run 5 on Windows): the Esc alone first.
        if powershell {
            self.sleep(ESC_ALONE);
        }
        if let Some(typed) = left {
            return Err(fail(format!(
                "after it ended the shell's command line held {typed:?}: a reply meant for it reached the shell"
            )));
        }
        let shown = text();
        let code = seen_code
            .or_else(|| programs::exit_code(&shown, &tag))
            .ok_or_else(|| fail("no exit code".into()))?;
        if code != plan.exit {
            return Err(fail(format!("it exited {code}, not {}", plan.exit)));
        }
        if let Some(expect) = &plan.expect {
            let re =
                regex::Regex::new(&format!("(?m){expect}")).map_err(|e| fail(e.to_string()))?;
            // After its start line; without one (its rows collapsed), its last screens' worth.
            let after = programs::after_start(&shown, &tag).unwrap_or_else(|| {
                let from = shown.char_indices().rev().nth(20_000).map_or(0, |(i, _)| i);
                &shown[from..]
            });
            if !re.is_match(after) {
                let tail: String = after
                    .chars()
                    .rev()
                    .take(300)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
                return Err(fail(format!("/{expect}/ is not in its output: {tail:?}")));
            }
        }
        let after = made(self.page(&window, "renderer.health", json!({})));
        if plan.page {
            match (before, after) {
                (Some(b), Some(a)) if a > b => {}
                (Some(b), Some(a)) => {
                    return Err(fail(format!(
                        "it made no page ({b} made before, {a} after)"
                    )))
                }
                _ => return Err(fail("the window's renderer could not be read".into())),
            }
        }
        Ok(json!({ "program": plan.id, "exit": code, "ms": started.elapsed().as_millis() as u64 }))
    }

    /// The workload in a pane (harness/soak/workload.*): its lines, its question answered by typing,
    /// then the full-screen program on the file it wrote, paged to its end and quit, where there is one.
    fn workload(&self, lp: &LoopRun, params: &Value) -> Result<Value, String> {
        let at = Self::pane_of(params);
        let lines = params["lines"].as_u64().unwrap_or(1000);
        let tag = lp.tag();
        let here = lock(&self.here).clone();
        let windows = self.platform.os == "windows";
        let sep = if windows { '\\' } else { '/' };
        let file = format!("{}{sep}soak-{}.txt", here.files.display(), lp.plan.id);
        let script = here.soak_dir.join(if windows {
            "workload.ps1"
        } else {
            "workload.sh"
        });
        let command = if windows {
            format!("powershell -NoProfile -ExecutionPolicy Bypass -File '{}' -Tag {tag} -Lines {lines} -File '{file}'", script.display())
        } else {
            format!("bash '{}' {tag} {lines} '{file}'", script.display())
        };
        // A wait that fails says what the pane ended with (its last rows, with the screen's).
        let wait = |pattern: String, ms: u64| {
            self.page(
                &at,
                "pane.waitFor",
                json!({ "pattern": pattern, "timeoutMs": ms }),
            )
            .map_err(|e| format!("{e}; the screen ends: {}", self.screen_tail(&at)))
        };
        self.page(&at, "pane.run", json!({ "command": command }))?;
        wait(format!("soak-type-{tag}"), 60_000 + lines * 40)?;
        self.type_text(&at, &format!("typed-{tag}\r"))?;
        wait(format!("^soak-done-{tag} typed=typed-{tag}\\s*$"), 30_000)?;
        let mut paged = false;
        if params["fullscreen"] == json!(true) {
            if let Some(program) = &here.fullscreen {
                let open = fullscreen_command(windows, program, &file);
                self.page(&at, "pane.run", json!({ "command": open }))?;
                wait(format!("^soak-file-{tag} line 1 "), 30_000)?;
                self.page(&at, "pane.send", json!({ "text": "G" }))?;
                wait(format!("^soak-file-end-{tag}"), 30_000)?;
                self.page(&at, "pane.send", json!({ "text": "q" }))?;
                // Back in the shell's screen (the command line that opened it shows again), and a
                // moment for the shell to take the keyboard back: what is typed meanwhile can go to the
                // program on its way out.
                wait(format!(r"soak-{}\.txt'", lp.plan.id), 30_000)?;
                self.sleep(Duration::from_millis(500));
                self.page(
                    &at,
                    "pane.run",
                    json!({ "command": format!("echo soak-back-{tag}") }),
                )?;
                wait(format!("^soak-back-{tag}\\s*$"), 30_000)?;
                paged = true;
            }
        }
        Ok(json!({ "tag": tag, "lines": lines, "paged": paged }))
    }

    // --- Samples and reports -------------------------------------------------------------------------

    /// With every loop parked, no window is open but the loops' own: any other (opened by a cycle that
    /// failed after, or too late to be its) is closed, so it is not counted in this sample or the next.
    fn close_strays(&self) {
        let ours: HashSet<String> = lock(&self.loops).iter().map(|l| l.window.clone()).collect();
        for label in self.link.ready().into_iter().filter(|l| !ours.contains(l)) {
            let closed = self.call(
                "window.close",
                json!({ "window": label }),
                runner::COMMAND_WAIT,
            );
            self.event(
                "soak.stray",
                json!({ "window": label, "closed": closed.is_ok() }),
            );
        }
    }

    /// Every loop's window asked to let go of its engine's caches (`take_sample`); one that cannot is
    /// said once.
    fn trim_memory(&self) {
        let windows: Vec<String> = lock(&self.loops).iter().map(|l| l.window.clone()).collect();
        for window in windows {
            if let Err(e) = self.call(
                "window.trimMemory",
                json!({ "window": window }),
                Duration::from_secs(10),
            ) {
                if self
                    .trim_failed
                    .swap(true, std::sync::atomic::Ordering::SeqCst)
                {
                    continue;
                }
                self.event(
                    "soak.trim.failed",
                    json!({ "window": window, "error": e.to_string() }),
                );
            }
        }
    }

    /// A leak hunt's (TERMPAPER_SOAK_JS_HEAP set): each loop's window's JS heap counted by class after the
    /// trim (Termpaper's window.jsHeap, the Mac's), an event of log.jsonl each (`soak.jsHeap`).
    fn js_heaps(&self) {
        if std::env::var_os("TERMPAPER_SOAK_JS_HEAP").is_none() {
            return;
        }
        self.set_phase("sampling: JS heaps");
        let windows: Vec<String> = lock(&self.loops).iter().map(|l| l.window.clone()).collect();
        for window in windows {
            let heap = self.call(
                "window.jsHeap",
                json!({ "window": window }),
                Duration::from_secs(240),
            );
            self.event(
                "soak.jsHeap",
                match heap {
                    Ok(heap) => json!({ "window": window, "heap": heap }),
                    Err(e) => json!({ "window": window, "error": e.to_string() }),
                },
            );
        }
    }

    /// Parks the loops (when `quiet`), lets the windows settle, samples, and lets the loops go on; the
    /// sample, kept in samples.jsonl, or none when there is no Termpaper to sample or the sampler failed.
    fn take_sample(&self, kind: &str, quiet: bool) -> Option<Sample> {
        let pid = if kind == "crash" {
            self.last_pid()?
        } else {
            self.pid()?
        };
        let every = self.opts.sample_min * 60.0;
        let settle = Duration::from_secs_f64((every * 0.05).clamp(2.0, 15.0));
        let span = (every * 0.035).clamp(2.0, 10.0);
        let mut parked = false;
        if quiet {
            self.set_phase("sampling: parking the loops");
            let mut ctl = lock(&self.ctl);
            ctl.pause = true;
            let until = Instant::now() + PARK_WAIT;
            loop {
                if ctl.running.iter().all(|id| ctl.parked.contains(id)) {
                    parked = true;
                    break;
                }
                // A crash or a hang meanwhile: nothing is coming to park.
                let broken = ctl
                    .stop
                    .as_ref()
                    .is_some_and(|s| matches!(s.state, "crashed" | "hung" | "failed"));
                if broken || (ctl.stop.is_some() && kind != "final") {
                    break;
                }
                let left = until.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    break;
                }
                ctl = self
                    .changed
                    .wait_timeout(ctl, left.min(Duration::from_millis(500)))
                    .unwrap_or_else(|p| p.into_inner())
                    .0;
            }
            drop(ctl);
            if parked {
                self.close_strays();
                // Each window's engine lets go of its caches first (Termpaper's window.trimMemory), so the
                // memory read is what the page keeps, not what the engine kept to be quick; the settle
                // below gives it the time.
                self.trim_memory();
                self.js_heaps();
                self.set_phase("sampling: idle");
                if kind != "final" && self.sleep(settle) {
                    parked = false;
                } else if kind == "final" {
                    std::thread::sleep(settle);
                }
            }
        }
        let here = lock(&self.here).soak_dir.clone();
        let dir = if here.as_os_str().is_empty() {
            std::path::absolute(&self.opts.config)
                .ok()?
                .parent()?
                .to_path_buf()
        } else {
            here
        };
        let raw = sample::take(
            &dir,
            pid,
            if parked || !quiet { span } else { 0.0 },
            *lock(&self.last_started),
            Duration::from_secs(120),
        );
        // Each loop's window's renderer, read while the loops are still parked (Termpaper's renderer.health):
        // a window that does not answer has no reading here.
        let renderer: BTreeMap<String, Renderer> = if matches!(kind, "crash" | "hang") {
            BTreeMap::new()
        } else {
            let windows: Vec<(String, String)> = lock(&self.loops)
                .iter()
                .map(|l| (l.id.clone(), l.window.clone()))
                .collect();
            windows
                .into_iter()
                .filter_map(|(id, window)| {
                    let read = self.call(
                        "renderer.health",
                        json!({ "window": window }),
                        Duration::from_secs(15),
                    );
                    serde_json::from_value::<Renderer>(read.ok()?)
                        .ok()
                        .map(|r| (id, r))
                })
                .collect()
        };
        // Termpaper's own malloc heap, read with the loops parked (its dev harness's app.heap).
        let termpaper_heap_mb = if matches!(kind, "crash" | "hang") {
            None
        } else {
            self.call("app.heap", json!({}), Duration::from_secs(10))
                .ok()
                .and_then(|v| v["heapMb"].as_f64())
        };
        if quiet {
            lock(&self.ctl).pause = false;
            self.changed.notify_all();
            self.set_phase(if self.stopping() {
                "stopping"
            } else {
                "running"
            });
        }
        let raw = match raw {
            Ok(raw) => raw,
            Err(e) => {
                self.event("soak.sample.failed", json!({ "kind": kind, "error": e }));
                return None;
            }
        };
        let log = termpaper::log_of(&self.launch.profile);
        let cycles: BTreeMap<String, Cycles> = lock(&self.loops)
            .iter()
            .map(|l| {
                (
                    l.id.clone(),
                    Cycles {
                        ok: l.ok,
                        failed: l.failed,
                    },
                )
            })
            .collect();
        let s = Sample {
            t: results::timestamp(SystemTime::now()),
            elapsed_min: self.minutes(),
            kind: kind.into(),
            quiet: quiet && parked,
            system: raw.system,
            procs: raw.procs,
            log_bytes: std::fs::metadata(&log).ok().map(|m| m.len()),
            cycles,
            renderer,
            termpaper_heap_mb,
        };
        if let Ok(line) = serde_json::to_string(&s) {
            let written = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.dir.join("samples.jsonl"))
                .and_then(|mut f| writeln!(f, "{line}"));
            if let Err(e) = written {
                self.event(
                    "soak.sample.unsaved",
                    json!({ "kind": kind, "error": e.to_string() }),
                );
            }
        }
        let t = s.totals(None);
        self.event("soak.sample", json!({ "kind": kind, "quiet": s.quiet, "procs": t.count, "privateMb": t.private_mb, "idleCpuPct": t.cpu_pct }));
        lock(&self.samples).push(s.clone());
        self.status();
        if !raw.root && !self.stopping() {
            self.stop("crashed", "the sampler found no Termpaper process");
        }
        Some(s)
    }

    /// The run as soak-run.json keeps it.
    fn info(&self) -> RunInfo {
        let stop = lock(&self.ctl).stop.clone();
        let here = lock(&self.here).clone();
        let hello = self.link.hello().unwrap_or(Value::Null);
        let loops = lock(&self.loops)
            .iter()
            .map(|l| LoopInfo {
                id: l.id.clone(),
                title: l.title.clone(),
                window: l.window.clone(),
                ok: l.ok,
                failed: l.failed,
                mean_cycle_s: (l.ok + l.failed > 0)
                    .then(|| l.cycle_secs / (l.ok + l.failed) as f64),
                last_cycle_s: l.last_cycle_s,
                errors: l.errors.clone(),
            })
            .collect();
        RunInfo {
            title: self.config.title.clone(),
            platform: self.label.clone(),
            os: format!("{}{}", self.platform.os, if self.platform.wsl { ", WSL" } else { "" }),
            started: results::timestamp(self.started_wall),
            planned_min: self.opts.minutes,
            sample_min: self.opts.sample_min,
            state: stop.as_ref().map_or("running", |s| s.state).into(),
            ended: stop.as_ref().map(|s| s.ended.clone()),
            end_min: stop.as_ref().map(|s| s.at_min),
            reason: stop.as_ref().map(|s| s.reason.clone()),
            termpaper: format!(
                "{} (version {}, pid {})",
                self.launch.program.display(),
                hello["version"].as_str().unwrap_or("?"),
                hello["pid"].as_u64().map_or("?".into(), |p| p.to_string())
            ),
            shell: here.shell,
            fullscreen: here.fullscreen,
            loops,
            notes: vec![
                "Window 3's scrollback is Termpaper's default, unlimited: 10,000 rows in memory, the older ones in the pane's store on disk.".into(),
                format!("Termpaper's log lines heard: {} (in termpaper.log).", self.log_lines.load(Ordering::Relaxed)),
            ],
            front: lock(&self.front_notes).clone(),
            thresholds: Thresholds { warmup_min: self.opts.warmup_min, ..Thresholds::default() },
        }
    }

    /// report.md, analysis.json and soak-run.json, each replacing the last; whether the run passes.
    fn write_report(&self) -> bool {
        let info = self.info();
        let samples = lock(&self.samples).clone();
        let a = analysis::analyze(&info, &samples);
        let written = format!(
            "{} ({} into the run)",
            results::timestamp(SystemTime::now()),
            analysis::hm(self.minutes())
        );
        let text = analysis::report(&info, &samples, &a, &written);
        let results = lock(&self.results);
        let _ = results.write("report.md", &text);
        let _ = results.write(
            "analysis.json",
            &serde_json::to_string_pretty(&a).unwrap_or_default(),
        );
        let _ = results.write(
            "soak-run.json",
            &serde_json::to_string_pretty(&info).unwrap_or_default(),
        );
        drop(results);
        self.event("soak.report", json!({ "passed": a.passed, "provisional": a.provisional, "findings": a.findings.len() }));
        let findings: Vec<String> = a
            .findings
            .iter()
            .filter(|f| f.severity != analysis::Severity::Info)
            .map(|f| {
                format!(
                    "{}: {}",
                    if f.severity == analysis::Severity::Fail {
                        "FAIL"
                    } else {
                        "warning"
                    },
                    f.what
                )
            })
            .collect();
        *lock(&self.last_report) = Some(json!({
            "passed": a.passed, "provisional": a.provisional, "at": analysis::hm(self.minutes()),
            "path": self.dir.join("report.md").to_string_lossy(), "findings": findings,
        }));
        self.status();
        a.passed
    }

    // --- The watchdog --------------------------------------------------------------------------------

    fn watch(&self) {
        let mut judge = Judge::default();
        let stop_file = self.dir.join("STOP");
        loop {
            if self.sleep(WATCH_EVERY) {
                return;
            }
            let windows: Vec<String> = lock(&self.loops).iter().map(|l| l.window.clone()).collect();
            let ready: HashSet<String> = self.link.ready().into_iter().collect();
            // Termpaper itself, then each window's page that listens.
            let mut probes = vec![(
                "Termpaper".to_string(),
                self.call("app.info", json!({}), PROBE_WAIT).map(|_| ()),
            )];
            for w in windows.iter().filter(|w| ready.contains(*w)) {
                if self.stopping() {
                    return;
                }
                let answered = self
                    .call("ui.state", json!({ "window": w }), PROBE_WAIT)
                    .map(|_| ());
                probes.push((format!("window {w}'s page"), answered));
            }
            let ctl = lock(&self.ctl);
            let loops: Vec<LoopLook> = ctl
                .running
                .iter()
                .map(|id| LoopLook {
                    id: id.clone(),
                    parked: ctl.parked.contains(id),
                    progress: ctl.progress.get(id).copied().unwrap_or_else(Instant::now),
                    current: lock(&self.loops)
                        .iter()
                        .find(|l| &l.id == id)
                        .map(|l| l.current.clone())
                        .unwrap_or_default(),
                })
                .collect();
            drop(ctl);
            let look = Look {
                now: Instant::now(),
                exited: lock(&self.exited).clone(),
                stop_file: stop_file.exists(),
                interrupted: INTERRUPTED.load(Ordering::SeqCst),
                windows: windows
                    .iter()
                    .map(|w| (w.clone(), ready.contains(w)))
                    .collect(),
                probes,
                loops,
            };
            match judge.look(&look) {
                Some(Verdict::Stop(state, why)) => {
                    self.stop(state, why);
                    return;
                }
                Some(Verdict::End(state, why)) => self.request_end(state, why),
                None => {}
            }
            self.status();
        }
    }

    /// macOS: the frontmost app, once a second (lsappinfo, as the soak's sampler reads it): should
    /// Termpaper or the harness ever be it, a window of the run has taken the focus, and the run fails.
    #[cfg(target_os = "macos")]
    fn watch_front(&self) {
        let front = || -> Option<u32> {
            let out = crate::spawn::helper("lsappinfo")
                .arg("front")
                .output()
                .ok()?;
            let asn = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let info = crate::spawn::helper("lsappinfo")
                .args(["info", "-only", "pid", &asn])
                .output()
                .ok()?;
            String::from_utf8_lossy(&info.stdout)
                .trim()
                .rsplit('=')
                .next()?
                .trim()
                .parse()
                .ok()
        };
        // Seconds since the user's last input: a key, a click, a move (CoreGraphics, the HID system's).
        #[link(name = "CoreGraphics", kind = "framework")]
        extern "C" {
            fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
        }
        const HID_SYSTEM_STATE: i32 = 1;
        const ANY_INPUT: u32 = !0;
        let mut judge = FrontJudge::default();
        loop {
            if self.sleep(Duration::from_secs(1)) {
                return;
            }
            let Some(pid) = front() else { continue };
            // SAFETY: a CoreGraphics query taking and returning plain values.
            let since_input =
                unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, ANY_INPUT) };
            let ending = lock(&self.ctl).ending.is_some();
            match judge.look(pid, self.pid(), std::process::id(), since_input, ending) {
                FrontVerdict::Fine => {}
                FrontVerdict::Users(why) => {
                    let at = format!("{} {why}", analysis::hm(self.minutes()));
                    self.event("soak.front", json!({ "users": true, "why": at }));
                    lock(&self.front_notes).push(at);
                }
                FrontVerdict::Taken(why) => {
                    self.stop("focused", why);
                    return;
                }
            }
        }
    }

    // --- The window ----------------------------------------------------------------------------------

    /// What the harness's window shows.
    pub fn status_value(&self) -> Value {
        let last = lock(&self.samples).last().map(|s| {
            let t = s.totals(None);
            json!({ "at": analysis::hm(s.elapsed_min), "kind": s.kind, "quiet": s.quiet, "procs": t.count,
                    "privateMb": t.private_mb.round(), "rssMb": t.rss_mb.round(), "handles": t.handles, "idleCpuPct": (t.cpu_pct * 10.0).round() / 10.0 })
        });
        let stop = lock(&self.ctl).stop.clone();
        json!({
            "title": self.config.title,
            "platform": self.label,
            "runDir": self.dir.to_string_lossy(),
            "phase": *lock(&self.phase),
            "elapsedMin": self.minutes(),
            "plannedMin": self.opts.minutes,
            "sampleMin": self.opts.sample_min,
            "firstReportMin": self.opts.first_report_min,
            "stop": stop.map(|s| json!({ "state": s.state, "reason": s.reason })),
            "loops": lock(&self.loops).iter().map(|l| json!({ "id": l.id, "title": l.title, "window": l.window, "ok": l.ok, "failed": l.failed, "lastError": l.last_error, "current": l.current })).collect::<Vec<_>>(),
            "lastSample": last,
            "samples": lock(&self.samples).len(),
            "report": *lock(&self.last_report),
        })
    }

    fn status(&self) {
        if let Some(app) = self.app.get() {
            let _ = app.emit(
                "harness-event",
                json!({ "type": "soak.status", "fields": self.status_value() }),
            );
        }
    }
}

/// How long after the user's own input (a click, a key) an app of the run coming to the front is taken
/// as the user's doing.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const USER_INPUT_WINDOW_S: f64 = 3.0;

/// What the frontmost watch (macOS) makes of one look.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, PartialEq)]
enum FrontVerdict {
    Fine,
    /// The user brought it forward (their input just before): a warning.
    Users(String),
    /// The run did: it took the focus, and fails.
    Taken(String),
}

/// The frontmost watch's memory: which app was in front at the last look.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Default)]
struct FrontJudge {
    last: Option<u32>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl FrontJudge {
    /// `front` now, against Termpaper's pid and the harness's; the seconds since the user's last input;
    /// whether an end has been asked for (Finish, whose click brings the harness forward). Judged when an
    /// app of the run comes to the front, not again while it stays there.
    fn look(
        &mut self,
        front: u32,
        termpaper: Option<u32>,
        harness: u32,
        since_input_s: f64,
        ending: bool,
    ) -> FrontVerdict {
        let before = self.last.replace(front);
        let who = if Some(front) == termpaper {
            "Termpaper"
        } else if front == harness {
            if ending {
                return FrontVerdict::Fine;
            }
            "the harness"
        } else {
            return FrontVerdict::Fine;
        };
        if before == Some(front) {
            return FrontVerdict::Fine;
        }
        if since_input_s <= USER_INPUT_WINDOW_S {
            FrontVerdict::Users(format!(
                "{who} (pid {front}) came to the front {since_input_s:.1} s after the user's input: the user's click?"
            ))
        } else {
            FrontVerdict::Taken(format!(
                "{who} (pid {front}) became the frontmost app with no input of the user's for {since_input_s:.0} s: a window of the run took the focus"
            ))
        }
    }
}

/// A loop as the watchdog sees it.
struct LoopLook {
    id: String,
    parked: bool,
    /// When it last finished a cycle, or was let go after a park.
    progress: Instant,
    current: String,
}

/// What the watchdog sees at one look.
struct Look {
    now: Instant,
    /// Termpaper's exit, as its watcher told it.
    exited: Option<String>,
    stop_file: bool,
    interrupted: bool,
    /// Each window of the test, and whether its page listens.
    windows: Vec<(String, bool)>,
    /// Each question asked (Termpaper's app.info, each page's ui.state), and whether it was answered.
    probes: Vec<(String, Result<(), String>)>,
    loops: Vec<LoopLook>,
}

#[derive(Debug, PartialEq)]
enum Verdict {
    /// The run ends at once: a crash or a hang.
    Stop(&'static str, String),
    /// The run ends once its loops have parked for a last sample: the STOP file, an interrupt.
    End(&'static str, String),
}

/// The watchdog's memory between looks: when each question was last answered, since when each window
/// has been gone.
#[derive(Default)]
struct Judge {
    last_ok: HashMap<String, Instant>,
    gone_since: HashMap<String, Instant>,
}

impl Judge {
    /// What this look says: a crash or a hang first, then an end asked for, else nothing.
    fn look(&mut self, look: &Look) -> Option<Verdict> {
        if let Some(why) = &look.exited {
            return Some(Verdict::Stop("crashed", why.clone()));
        }
        for (w, ready) in &look.windows {
            if *ready {
                self.gone_since.remove(w);
            } else if look
                .now
                .duration_since(*self.gone_since.entry(w.clone()).or_insert(look.now))
                > WINDOW_GONE_AFTER
            {
                return Some(Verdict::Stop(
                    "crashed",
                    format!("window {w}, a window of the test, has been gone (its page not listening) for {} s", WINDOW_GONE_AFTER.as_secs()),
                ));
            }
        }
        for (name, answered) in &look.probes {
            match answered {
                Ok(()) => {
                    self.last_ok.insert(name.clone(), look.now);
                }
                Err(e) => {
                    let since = *self.last_ok.entry(name.clone()).or_insert(look.now);
                    if look.now.duration_since(since) > HANG_AFTER {
                        return Some(Verdict::Stop(
                            "hung",
                            format!(
                                "{name} has not answered for {} s (the last: {e})",
                                HANG_AFTER.as_secs()
                            ),
                        ));
                    }
                }
            }
        }
        // A loop that finishes no cycle, its parked time aside.
        if let Some(l) = look
            .loops
            .iter()
            .find(|l| !l.parked && look.now.duration_since(l.progress) > STALL_AFTER)
        {
            return Some(Verdict::Stop(
                "hung",
                format!(
                    "loop {} finished no cycle for {} min (it was in {})",
                    l.id,
                    STALL_AFTER.as_secs() / 60,
                    l.current
                ),
            ));
        }
        if look.stop_file {
            return Some(Verdict::End(
                "stopped",
                "the STOP file in the run's folder (scripts/soak.* --stop)".into(),
            ));
        }
        if look.interrupted {
            return Some(Verdict::End(
                "stopped",
                "interrupted (Ctrl+C, SIGINT or SIGTERM)".into(),
            ));
        }
        None
    }
}

/// The machine kept awake, and its display on, for the run's life: Windows by the run's thread's
/// execution state, the Mac by caffeinate, WSL by a Windows PowerShell that holds the same state until
/// the harness lets go of its input. A KDE desktop's screen is kept on by run.sh (kde-inhibit).
struct Awake {
    #[cfg(windows)]
    held: bool,
    child: Option<std::process::Child>,
}

#[cfg(windows)]
extern "system" {
    fn SetThreadExecutionState(flags: u32) -> u32;
}

impl Awake {
    fn hold(soak: &Soak) -> Awake {
        #[cfg(windows)]
        {
            // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED, on this thread, which runs the run.
            // SAFETY: takes and returns plain flags.
            let held = unsafe { SetThreadExecutionState(0x8000_0000 | 0x1 | 0x2) } != 0;
            soak.event(
                "soak.awake",
                json!({ "how": "SetThreadExecutionState", "held": held }),
            );
            Awake { held, child: None }
        }
        #[cfg(not(windows))]
        {
            let mut command = if cfg!(target_os = "macos") {
                let mut c = crate::spawn::helper("/usr/bin/caffeinate");
                c.args(["-dims", "-w", &std::process::id().to_string()]);
                Some(c)
            } else if soak.platform.wsl {
                let ps = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
                let mut c = crate::spawn::helper(if Path::new(ps).is_file() {
                    ps
                } else {
                    "powershell.exe"
                });
                c.args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Add-Type -Name P -Namespace W -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'; \
                     [void][W.P]::SetThreadExecutionState([uint32]'0x80000003'); [void][Console]::In.ReadToEnd()",
                ]);
                Some(c)
            } else {
                None
            };
            let child = command.as_mut().and_then(|c| {
                c.stdin(std::process::Stdio::piped())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .ok()
            });
            let how = if cfg!(target_os = "macos") {
                "caffeinate -dims"
            } else if soak.platform.wsl {
                "Windows PowerShell, SetThreadExecutionState"
            } else {
                "run.sh (kde-inhibit, where there is KDE)"
            };
            soak.event(
                "soak.awake",
                json!({ "how": how, "held": child.is_some() || command.is_none() }),
            );
            Awake { child }
        }
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        #[cfg(windows)]
        if self.held {
            // SAFETY: takes and returns plain flags.
            unsafe {
                SetThreadExecutionState(0x8000_0000);
            }
        }
        // Its own child, stopped through its own handle: its input closed first (WSL's PowerShell ends
        // at it), then ended.
        if let Some(mut child) = self.child.take() {
            drop(child.stdin.take());
            std::thread::sleep(Duration::from_millis(300));
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// `--soak-report <run>`: a run's folder read again (soak-run.json, samples.jsonl) and its report written
/// there; whether it passed.
pub fn report_again(dir: &Path) -> Result<(bool, PathBuf, String), String> {
    let info: RunInfo = serde_json::from_str(
        &std::fs::read_to_string(dir.join("soak-run.json"))
            .map_err(|e| format!("{}: {e}", dir.join("soak-run.json").display()))?,
    )
    .map_err(|e| format!("soak-run.json: {e}"))?;
    let text = std::fs::read_to_string(dir.join("samples.jsonl")).unwrap_or_default();
    let samples: Vec<Sample> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).map_err(|e| format!("samples.jsonl: {e}")))
        .collect::<Result<_, _>>()?;
    let a = analysis::analyze(&info, &samples);
    let report = analysis::report(
        &info,
        &samples,
        &a,
        &format!("{} (read again)", results::timestamp(SystemTime::now())),
    );
    let path = dir.join("report.md");
    std::fs::write(&path, &report).map_err(|e| format!("{}: {e}", path.display()))?;
    let _ = std::fs::write(
        dir.join("analysis.json"),
        serde_json::to_string_pretty(&a).unwrap_or_default(),
    );
    let first = report.lines().next().unwrap_or_default().to_string();
    Ok((a.passed, path, first))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn look(at: Instant, f: impl FnOnce(&mut Look)) -> Look {
        let mut l = Look {
            now: at,
            exited: None,
            stop_file: false,
            interrupted: false,
            windows: vec![("main".into(), true), ("termpaper-2".into(), true)],
            probes: vec![
                ("Termpaper".into(), Ok(())),
                ("window main's page".into(), Ok(())),
            ],
            loops: vec![LoopLook {
                id: "selftest".into(),
                parked: false,
                progress: at,
                current: "pane.run".into(),
            }],
        };
        f(&mut l);
        l
    }

    #[test]
    fn a_pane_is_waited_for_at_its_shells_prompt() {
        let powershell = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
        let ps = regex::Regex::new(&format!("(?m){}", prompt_pattern(powershell))).unwrap();
        assert!(ps.is_match(
            "Windows PowerShell\nCopyright (C) Microsoft Corporation.\n\nPS C:\\Users\\Sean>"
        ));
        assert!(!ps.is_match(
            "Windows PowerShell\nCopyright (C) Microsoft Corporation. All rights reserved."
        ));
        let sh = regex::Regex::new(&format!("(?m){}", prompt_pattern("/bin/bash"))).unwrap();
        assert!(sh.is_match("user@host:~$"));
        assert!(sh.is_match("bash-3.2$ "));
        assert!(!sh.is_match("Last login: Thu Nov 12"));
    }

    #[test]
    fn the_watchdog_tells_a_hang_a_crash_a_stall_and_a_stop() {
        let t0 = Instant::now();
        let s = Duration::from_secs;
        // A page silent for 181 s: hung; for 170 s, not yet.
        let mut j = Judge::default();
        assert_eq!(j.look(&look(t0, |_| {})), None);
        let silent = |l: &mut Look| l.probes[1].1 = Err("timed out".into());
        assert_eq!(j.look(&look(t0 + s(10), silent)), None);
        assert_eq!(
            j.look(&look(t0 + s(170), |l| {
                silent(l);
                l.loops[0].progress = t0 + s(170)
            })),
            None
        );
        let hung = j.look(&look(t0 + s(181), |l| {
            silent(l);
            l.loops[0].progress = t0 + s(181)
        }));
        assert!(
            matches!(&hung, Some(Verdict::Stop("hung", why)) if why.starts_with("window main's page has not answered for 180 s")),
            "{hung:?}"
        );
        // A window gone for 61 s: crashed.
        let mut j = Judge::default();
        let gone = |l: &mut Look| l.windows[1].1 = false;
        assert_eq!(j.look(&look(t0, gone)), None);
        let crashed = j.look(&look(t0 + s(61), |l| {
            gone(l);
            l.loops[0].progress = t0 + s(61)
        }));
        assert!(
            matches!(&crashed, Some(Verdict::Stop("crashed", why)) if why.contains("termpaper-2")),
            "{crashed:?}"
        );
        // Termpaper's exit comes first.
        let exited = Judge::default().look(&look(t0, |l| {
            l.exited = Some("Termpaper exited by itself (code 3)".into())
        }));
        assert_eq!(
            exited,
            Some(Verdict::Stop(
                "crashed",
                "Termpaper exited by itself (code 3)".into()
            ))
        );
        // Parked for 20 minutes: no stall; running with no cycle for 16: hung.
        let mut j = Judge::default();
        assert_eq!(
            j.look(&look(t0 + s(20 * 60), |l| {
                l.loops[0].parked = true;
                l.loops[0].progress = t0;
            })),
            None
        );
        let stalled = j.look(&look(t0 + s(16 * 60), |l| l.loops[0].progress = t0));
        assert!(
            matches!(&stalled, Some(Verdict::Stop("hung", why)) if why.contains("loop selftest finished no cycle for 15 min (it was in pane.run)")),
            "{stalled:?}"
        );
        // The STOP file, and an interrupt: an end with the last sample.
        assert!(
            matches!(Judge::default().look(&look(t0, |l| l.stop_file = true)), Some(Verdict::End("stopped", why)) if why.contains("STOP file"))
        );
        assert!(
            matches!(Judge::default().look(&look(t0, |l| l.interrupted = true)), Some(Verdict::End("stopped", why)) if why.contains("interrupted"))
        );
    }

    #[test]
    fn the_frontmost_watch_tells_the_runs_activation_from_the_users() {
        let (tp, harness, other) = (Some(70), 30, 99);
        let mut j = FrontJudge::default();
        assert_eq!(j.look(other, tp, harness, 100.0, false), FrontVerdict::Fine);
        // Termpaper to the front with no input of the user's for a minute: taken.
        assert!(
            matches!(j.look(70, tp, harness, 60.0, false), FrontVerdict::Taken(why) if why.starts_with("Termpaper (pid 70)"))
        );
        // The user clicks Termpaper's window to look: a warning, and not again while it stays in front.
        let mut j = FrontJudge::default();
        assert_eq!(j.look(other, tp, harness, 100.0, false), FrontVerdict::Fine);
        assert!(
            matches!(j.look(70, tp, harness, 0.4, false), FrontVerdict::Users(why) if why.contains("the user's click"))
        );
        assert_eq!(j.look(70, tp, harness, 30.0, false), FrontVerdict::Fine);
        // The harness's window, clicked: a warning; once Finish has asked for the end: nothing.
        assert!(matches!(
            j.look(harness, tp, harness, 1.0, false),
            FrontVerdict::Users(_)
        ));
        let mut j = FrontJudge::default();
        assert_eq!(j.look(harness, tp, harness, 0.2, true), FrontVerdict::Fine);
        // The harness to the front by itself (its own launch): taken.
        let mut j = FrontJudge::default();
        assert!(
            matches!(j.look(harness, tp, harness, 40.0, false), FrontVerdict::Taken(why) if why.starts_with("the harness"))
        );
    }

    #[test]
    fn an_errors_kind_leaves_its_numbers_out() {
        assert_eq!(
            kind_of("pane.waitFor: timed out waiting for /^soak-done-selftest-c12 typed/ after 60000 ms"),
            "pane.waitFor: timed out waiting for /^soak-done-selftest-c# typed/ after # ms"
        );
    }

    #[test]
    fn less_is_told_the_workloads_file_is_utf8() {
        assert_eq!(
            fullscreen_command(false, "/usr/bin/less", "/tmp/soak-history.txt"),
            "LESSCHARSET=utf-8 '/usr/bin/less' '/tmp/soak-history.txt'"
        );
        let ps = fullscreen_command(true, r"C:\Git\less.exe", r"C:	\soak-history.txt");
        assert!(
            ps.contains("$env:LESSCHARSET='utf-8';")
                && ps.ends_with(r"& 'C:\Git\less.exe' 'C:	\soak-history.txt'"),
            "{ps}"
        );
    }

    #[test]
    fn a_pages_methods_go_to_the_loops_window() {
        for m in [
            "ui.click",
            "pane.run",
            "tab.new",
            "settings.set",
            "window.new",
            "app.shells",
        ] {
            assert!(page_method(m), "{m}");
        }
        for m in ["app.info", "window.close", "window.move", "log.read"] {
            assert!(!page_method(m), "{m}");
        }
    }

    #[test]
    fn a_run_is_read_again_from_its_folder() {
        let dir = std::env::temp_dir().join(format!("termpaper-soak-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let info = RunInfo {
            title: "Soak".into(),
            platform: "windows".into(),
            state: "stopped".into(),
            end_min: Some(10.0),
            ..RunInfo::default()
        };
        std::fs::write(
            dir.join("soak-run.json"),
            serde_json::to_string(&info).unwrap(),
        )
        .unwrap();
        let s = Sample {
            kind: "interval".into(),
            elapsed_min: 5.0,
            ..Sample::default()
        };
        std::fs::write(
            dir.join("samples.jsonl"),
            format!("{}\n", serde_json::to_string(&s).unwrap()),
        )
        .unwrap();
        let (passed, path, first) = report_again(&dir).unwrap();
        assert!(passed);
        assert!(first.contains("Soak: windows"), "{first}");
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("Stopped early at 0:10"));
        // Only the folder this test made, which holds what it wrote.
        if dir.join("soak-run.json").is_file() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}
