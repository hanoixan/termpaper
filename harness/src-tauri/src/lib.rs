//! The dev harness (README.md "Dev harness"): a window with a check list beside a Termpaper it starts
//! from a scratch profile. Termpaper connects back over a WebSocket on 127.0.0.1 (server.rs), and the
//! harness runs each auto step's commands through it (runner.rs) and keeps every step, answer,
//! command result, Termpaper log line and capture in the run's results folder (results.rs). With
//! `--soak` it runs the load and soak test instead of a check list (soak/). A development tool only:
//! no release script builds it.

mod agent_env;
mod beat;
mod checklist;
mod clipboard;
mod layout;
// Windows' Redirection Guard: Termpaper's own module (a harness that has it starts itself again without it).
#[cfg(windows)]
#[allow(dead_code)]
#[path = "../../../src-tauri/src/redirection_guard.rs"]
mod redirection_guard;
mod regression;
mod results;
mod resume;
mod runner;
mod server;
mod soak;
mod sound;
mod spawn;
mod termpaper;

use checklist::{CheckList, Kind, Platform};
use clap::Parser;
use results::{Answer, Results, StepLine};
use serde_json::{json, Value};
use server::{Link, Sink};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use tauri::{Emitter, Manager};
use termpaper::{Launch, Process};

#[derive(Parser, Debug, Clone)]
#[command(
    name = "termpaper-harness",
    about = "Termpaper's dev harness: a check list beside a Termpaper it starts"
)]
pub struct Args {
    /// The check list (harness/checks/<name>.json); or --soak
    #[arg(long)]
    pub check: Option<PathBuf>,
    /// The Termpaper program to start: a dev-harness build (scripts/harness/build.*)
    #[arg(long)]
    pub termpaper: Option<PathBuf>,
    /// Where results go: <results>/<platform>/<check>/<stamp>/ (harness-results in the current folder by default)
    #[arg(long, default_value = "harness-results")]
    pub results: PathBuf,
    /// The platform's name in the results (windows, wsl, linux or macos by default)
    #[arg(long)]
    pub platform: Option<String>,
    /// Termpaper's profile, kept across its restarts in the run (a new one under the temp folder by default)
    #[arg(long)]
    pub profile: Option<PathBuf>,
    /// Neither window takes the focus, nor is activated (the harness's own test)
    #[arg(long)]
    pub unfocused: bool,
    /// A scripted user's answers (harness/checks/<name>.fake.json): the harness answers its own steps
    #[arg(long)]
    pub fake_user: Option<PathBuf>,
    /// Keep the profile the harness made for Termpaper once the run is finished (it is removed otherwise;
    /// one given with --profile is always kept)
    #[arg(long)]
    pub keep_profile: bool,
    /// The release tests: the steps marked "release" run too (they are skipped otherwise)
    #[arg(long)]
    pub release: bool,
    /// The steps marked "takesFocus" run too: they take the focus from the user's desktop (macOS's real full
    /// screen, say), so they are not run otherwise, neither passed nor failed
    #[arg(long)]
    pub allow_focus: bool,
    /// The automatic steps only: the manual ones are not run, and the harness finishes by itself after
    /// the last automatic one. Neither window takes the focus (as --unfocused)
    #[arg(long)]
    pub auto_only: bool,
    /// Only these manual steps are asked (ids, comma-separated): every automatic step runs, and the other
    /// manual steps are "not rechecked", neither passed nor failed. Not with --auto-only or --soak
    #[arg(long, value_delimiter = ',')]
    pub manual: Option<Vec<String>>,
    /// The check list's manual steps, a line each (`id: title`), and the harness exits: no window opens.
    /// A --manual given too is checked first, as a run's start checks it
    #[arg(long)]
    pub list_manual: bool,
    /// What this build of the harness has, a feature a line (FEATURES), and the harness exits: no window
    /// opens. The start scripts refuse a build without `no-window-helpers`
    #[arg(long)]
    pub features: bool,
    /// Every step, whatever the regression schedule says (regression.rs): by default a run takes the
    /// active steps and the due ones, and asks no manual step that is stable and not due
    #[arg(long)]
    pub all: bool,
    /// The regression schedule's plan for the check list (or, with --check naming a folder, every list in
    /// it): each step active (with why), due or not due, and what a run would take. No window opens. Exits
    /// 3 when a single list has nothing to run
    #[arg(long)]
    pub plan: bool,
    /// Another folder of results the history is read from, besides --results, the main checkout's and its
    /// worktrees' harness-results (more than once for several)
    #[arg(long)]
    pub history: Vec<PathBuf>,
    /// The regression report written to this file (Markdown), for every list in --check's folder and every
    /// platform in the history; no window opens
    #[arg(long)]
    pub regression_report: Option<PathBuf>,
    /// The load and soak test's plan (harness/soak/soak.json), run instead of a check list: three windows
    /// looping as fast as they can, sampled, and reported on (reference/designs/soak-test.md). Unfocused
    #[arg(long)]
    pub soak: Option<PathBuf>,
    /// How long the soak runs, in minutes
    #[arg(long, default_value_t = 1440.0)]
    pub soak_minutes: f64,
    /// Minutes between the soak's samples
    #[arg(long, default_value_t = 5.0)]
    pub sample_minutes: f64,
    /// When the soak's first report is written, in minutes from its start
    #[arg(long, default_value_t = 60.0)]
    pub first_report_minutes: f64,
    /// Minutes between the soak's reports after the first
    #[arg(long, default_value_t = 60.0)]
    pub report_minutes: f64,
    /// The soak's warm-up, in minutes: its samples are left out of the trends
    #[arg(long, default_value_t = 60.0)]
    pub warmup_minutes: f64,
    /// A soak run's folder: its report written again from its samples (no window opens); exits 1 if it fails
    #[arg(long)]
    pub soak_report: Option<PathBuf>,
    /// A new run, even if a run with these arguments was cut short (resume.rs): that run's record is dropped.
    /// Started with no --check, the harness takes up the newest run cut short
    #[arg(long)]
    pub no_resume: bool,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The platform's name in the results: given, else the OS's (WSL told apart).
pub(crate) fn platform_label(given: Option<&str>, platform: &Platform) -> String {
    match given {
        Some(label) => results::file_part(label),
        None if platform.wsl => "wsl".into(),
        None => platform.os.clone(),
    }
}

/// The run's `--manual` filter, checked against its check list: none, or the manual steps it asks.
pub(crate) fn manual_filter(args: &Args, check: &CheckList) -> Result<Option<Vec<String>>, String> {
    let Some(ids) = &args.manual else {
        return Ok(None);
    };
    if args.auto_only {
        return Err("--manual asks some manual steps, --auto-only none: give one of them".into());
    }
    if args.soak.is_some() {
        return Err("--manual is for a check list's run, not --soak".into());
    }
    check.manual_filter(ids).map(Some)
}

/// Whether a run asks `step`: every automatic step; a manual one unless --auto-only, a --manual filter
/// that leaves it out, or (without a filter) the regression schedule's plan, which leaves it out when it is
/// stable and not due.
pub(crate) fn asks(
    step: &checklist::Step,
    auto_only: bool,
    manual: Option<&[String]>,
    plan: Option<&regression::CheckPlan>,
) -> bool {
    step.kind == Kind::Auto
        || (!auto_only
            && match manual {
                Some(ids) => ids.contains(&step.id),
                None => plan.is_none_or(|p| p.runs(&step.id)),
            })
}

/// What the regression schedule says of step `id` in the summary and the window.
fn regression_text(plan: &regression::CheckPlan, id: &str) -> Option<String> {
    let s = plan.step(id).filter(|s| s.here)?;
    let mut text = s.text(&plan.platform);
    if plan.all {
        text.push_str(" (--all: run)");
    } else if s.runs
        && s.stable()
        && s.kind == Kind::Auto
        && !matches!(s.status, regression::Status::Due { .. })
    {
        text.push_str(" (runs: its check runs)");
    }
    Some(text)
}

/// Each step's line in the summary, before the run.
pub(crate) fn step_lines(
    check: &CheckList,
    platform: &Platform,
    release: bool,
    allow_focus: bool,
    auto_only: bool,
    manual: Option<&[String]>,
    plan: Option<&regression::CheckPlan>,
) -> Vec<StepLine> {
    check
        .steps
        .iter()
        .map(|s| StepLine {
            id: s.id.clone(),
            title: s.title.clone(),
            kind: s.kind.as_str().into(),
            skipped_here: !s.applies(platform),
            release_only: s.applies(platform) && !s.here(platform, release, true),
            focus_only: s.focus_held(platform, release, allow_focus),
            not_run: auto_only && s.kind == Kind::Manual,
            not_rechecked: !auto_only && manual.is_some() && !asks(s, auto_only, manual, None),
            not_due: s.kind == Kind::Manual
                && !auto_only
                && manual.is_none()
                && !asks(s, auto_only, None, plan),
            regression: plan.and_then(|p| regression_text(p, &s.id)),
            ..StepLine::default()
        })
        .collect()
}

/// A run of one check list.
pub struct Session {
    args: Args,
    check: CheckList,
    platform: Platform,
    label: String,
    stamp: String,
    results: Arc<Mutex<Results>>,
    link: Arc<Link>,
    launch: Launch,
    process: Mutex<Option<Process>>,
    /// Termpaper runs stopped for an update, kept until the run ends: what they started lives on (a
    /// restart that keeps the shells: their shells and its holder, in their job on Windows).
    kept_runs: Mutex<Vec<Process>>,
    lines: Mutex<Vec<StepLine>>,
    fake_user: Option<Value>,
    /// The manual steps a --manual filter asks (every one without it).
    manual: Option<Vec<String>>,
    /// The regression schedule's plan (none: every step, as a scripted user's run or --all's).
    plan: Option<regression::CheckPlan>,
    /// The commit Termpaper's checkout is at, and whether it had uncommitted changes.
    commit: Option<(String, bool)>,
    finished: Mutex<bool>,
    /// Held by each of the run's actions (a step's run, an answer, a restart, Finish): one at a time, so
    /// Finish waits for what is in flight, and nothing starts Termpaper again after it.
    actions: Mutex<()>,
    harness_bounds: termpaper_harness_protocol::Bounds,
    /// The run's record while it goes (resume.rs), and the folder it is kept in (none: no app-data folder).
    record: resume::Record,
    state: Option<PathBuf>,
    /// A run taken up after a restart: the answers it keeps, and where it went on.
    kept: Option<resume::Kept>,
    /// The harness's window was closed: the run is abandoned, not cut short, and is not taken up again.
    abandoned: AtomicBool,
}

/// How a run was started: the harness's arguments as given and the folder they were given in.
pub struct Invocation {
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

impl Session {
    fn new(
        args: Args,
        plan: Option<regression::CheckPlan>,
        app: Arc<OnceLock<tauri::AppHandle>>,
        area: Option<(f64, f64, f64, f64)>,
        invocation: Invocation,
        resume: Option<resume::Record>,
    ) -> Result<Session, String> {
        let check = CheckList::load(args.check.as_deref().ok_or("no --check")?)?;
        let manual = manual_filter(&args, &check)?;
        let commit = args
            .check
            .as_deref()
            .and_then(check_dir)
            .and_then(|d| regression::head_commit(&d));
        let platform = Platform::here();
        let label = platform_label(args.platform.as_deref(), &platform);
        // A run taken up (resume.rs) goes on in its folder, with its profile; what its log says is read first.
        let (stamp, dir, earlier) = match &resume {
            Some(r) => {
                let log = std::fs::read_to_string(r.results.join("log.jsonl"))
                    .map_err(|e| format!("{}: {e}", r.results.display()))?;
                (
                    r.stamp.clone(),
                    r.results.clone(),
                    Some(resume::read_log(&log)),
                )
            }
            None => {
                let stamp = results::stamp(SystemTime::now());
                let dir = args.results.join(&label).join(&check.name).join(&stamp);
                (stamp, dir, None)
            }
        };
        let results = Arc::new(Mutex::new(match &resume {
            Some(_) => Results::reopen(&dir)?,
            None => Results::create(&dir)?,
        }));
        let fake_user = match &args.fake_user {
            Some(path) => Some(
                std::fs::read_to_string(path)
                    .map_err(|e| format!("{}: {e}", path.display()))
                    .and_then(|t| {
                        serde_json::from_str::<Value>(&t)
                            .map_err(|e| format!("{}: {e}", path.display()))
                    })?,
            ),
            None => None,
        };
        let sink: Sink = {
            let results = results.clone();
            Arc::new(move |kind: &str, fields: Value| {
                lock(&results).event(kind, fields.clone());
                if let Some(app) = app.get() {
                    let _ = app.emit("harness-event", json!({ "type": kind, "fields": fields }));
                }
            })
        };
        let link = Link::listen(
            sink,
            json!({ "check": check.name, "run": dir.to_string_lossy() }),
        )?;
        let (harness_bounds, termpaper_bounds) =
            layout::side_by_side(area.unwrap_or((0.0, 0.0, 1920.0, 1040.0)));
        let profile = match &resume {
            Some(r) => {
                // From an empty profile (resume.rs empty_profile); the log of the part before the restart
                // kept under its own name.
                let n = earlier.as_ref().map_or(0, |e| e.restarts) + 1;
                let before = dir.join("termpaper.log");
                if before.exists() {
                    let _ = std::fs::rename(&before, dir.join(resume::log_before_restart(n)));
                }
                if args.profile.is_none() {
                    resume::empty_profile(&r.profile, &std::env::temp_dir())?;
                }
                r.profile.clone()
            }
            None => args.profile.clone().unwrap_or_else(|| {
                std::env::temp_dir()
                    .join(format!("termpaper-harness-{}-{label}-{stamp}", check.name))
            }),
        };
        let termpaper = args.termpaper.clone().ok_or("no --termpaper")?;
        let program = std::path::absolute(&termpaper).unwrap_or(termpaper);
        let launch = Launch {
            program,
            profile: std::path::absolute(&profile).unwrap_or(profile),
            url: link.url.clone(),
            token: link.token.clone(),
            bounds: termpaper_bounds,
            unfocused: args.unfocused,
            output: Some(dir.join("termpaper-output.txt")),
            disclaim: false,
            env: check_env(&check),
            remove_env: agent_env::own(),
        };
        let mut lines = step_lines(
            &check,
            &platform,
            args.release,
            args.allow_focus,
            args.auto_only,
            manual.as_deref(),
            plan.as_ref(),
        );
        let kept = earlier.map(|e| resume::keep(&mut lines, &e));
        let schedule: serde_json::Map<String, Value> = lines
            .iter()
            .filter_map(|l| Some((l.id.clone(), json!(l.regression.clone()?))))
            .collect();
        let record = resume::Record {
            name: check.name.clone(),
            check: args
                .check
                .as_deref()
                .map(|c| std::path::absolute(c).unwrap_or(c.to_path_buf()))
                .unwrap_or_default(),
            args: invocation.args,
            cwd: invocation.cwd,
            results: std::path::absolute(&dir).unwrap_or(dir.clone()),
            profile: launch.profile.clone(),
            platform: label.clone(),
            stamp: stamp.clone(),
            pid: std::process::id(),
        };
        let state = resume::state_dir();
        // Where the record is kept, or why it is not.
        let kept_record = state.as_deref().map(|s| match resume::write(s, &record) {
            Ok(p) => p.to_string_lossy().into_owned(),
            Err(e) => format!("not kept: {e}"),
        });
        if let Some(kept) = &kept {
            lock(&results).event(
                "run.resume",
                json!({
                    "harness": env!("CARGO_PKG_VERSION"), "pid": record.pid, "restarts": kept.restarts + 1,
                    "keptAnswers": kept.ids(&lines), "from": kept.from.map(|i| &lines[i].id),
                    "record": kept_record,
                }),
            );
        } else {
            lock(&results).event(
                "run.start",
                json!({
                "check": check.name, "checkFile": args.check.as_deref().map(Path::to_string_lossy), "title": check.title,
                "platform": label, "os": platform.os, "wsl": platform.wsl,
                "harness": env!("CARGO_PKG_VERSION"), "features": FEATURES, "unfocused": args.unfocused,
                "fakeUser": args.fake_user.as_ref().map(|p| p.to_string_lossy().into_owned()),
                "release": args.release, "allowFocus": args.allow_focus, "autoOnly": args.auto_only, "manual": manual, "all": args.all,
                "commit": commit.as_ref().map(|c| &c.0), "dirty": commit.as_ref().map(|c| c.1), "regression": schedule,
                "steps": check.steps.iter().map(|s| json!({ "id": s.id, "kind": s.kind, "here": s.here(&platform, args.release, args.allow_focus) })).collect::<Vec<_>>(),
                "record": kept_record,
            }),
            );
        }
        Ok(Session {
            args,
            check,
            platform,
            label,
            stamp,
            results,
            link,
            launch,
            process: Mutex::new(None),
            kept_runs: Mutex::new(Vec::new()),
            lines: Mutex::new(lines),
            fake_user,
            manual,
            plan,
            commit,
            finished: Mutex::new(false),
            actions: Mutex::new(()),
            harness_bounds,
            record,
            state,
            kept,
            abandoned: AtomicBool::new(false),
        })
    }

    /// The step's answer kept from before a restart, if any.
    fn kept_answer(&self, index: usize) -> Option<&Answer> {
        self.kept.as_ref()?.answers.get(index)?.as_ref()
    }

    /// The run's record dropped: it is not taken up again.
    fn drop_record(&self) {
        if let Some(state) = &self.state {
            resume::delete(state, &self.record);
        }
    }

    fn event(&self, kind: &str, fields: Value) {
        lock(&self.results).event(kind, fields);
    }

    fn dir(&self) -> PathBuf {
        lock(&self.results).dir().to_path_buf()
    }

    /// One of the run's actions, once the one before it is done; none once the run is finished.
    fn action<T>(&self, f: impl FnOnce(&Session) -> Result<T, String>) -> Result<T, String> {
        let _turn = lock(&self.actions);
        if *lock(&self.finished) {
            return Err("the run is finished".into());
        }
        f(self)
    }

    fn start_termpaper(&self, app: &tauri::AppHandle) -> Result<u32, String> {
        // Held while it starts, so a Finish (or the harness's exit) and a start never cross.
        let finished = lock(&self.finished);
        if *finished {
            return Err("the run is finished: Termpaper is not started again".into());
        }
        self.link.reset();
        let results = self.results.clone();
        let app = app.clone();
        let process = Process::start(&self.launch, move |code, signal| {
            let fields = json!({ "code": code, "signal": signal });
            lock(&results).event("termpaper.exited", fields.clone());
            let _ = app.emit(
                "harness-event",
                json!({ "type": "termpaper.exited", "fields": fields }),
            );
        })?;
        let pid = process.pid;
        let mut started = self.launch.describe();
        // The harness's own Redirection Guard, which the Termpaper it starts inherits.
        if let Some(guard) = HARNESS_GUARD.get() {
            started["harnessRedirectionGuard"] = json!(guard);
        }
        started["pid"] = json!(pid);
        self.event("termpaper.start", started);
        *lock(&self.process) = Some(process);
        drop(finished);
        Ok(pid)
    }

    /// Asks Termpaper to quit, and stops the process it started if it has not gone after a while.
    fn stop_termpaper(&self) {
        self.stop_termpaper_as(false);
    }

    /// Asks Termpaper to quit (`update`: as for an update, its windows saved to come back, which takes
    /// longer), and stops it if it has not.
    fn stop_termpaper_as(&self, update: bool) {
        let Some(process) = lock(&self.process).take() else {
            return;
        };
        if !process.running() {
            return;
        }
        let asked = self.link.request(
            "app.quit",
            json!({ "update": update }),
            Duration::from_secs(5),
        );
        let quit = process.wait(Duration::from_secs(if update { 40 } else { 15 }));
        if !quit {
            process.kill();
            process.wait(Duration::from_secs(5));
        }
        // Its web views end after it; the next start waits for them, and they are ended past 10 s. After
        // an update the shells it kept (and its holder) live on, for the next start: only the web
        // views are waited for, and it is kept, not ended, until the run ends.
        let settled = if update && quit {
            process.settle_web_views(Duration::from_secs(10))
        } else {
            process.settle(Duration::from_secs(10))
        };
        // What it left running is ended too, unless it is kept for the next start.
        let ended_rest = !(settled || update && quit);
        if ended_rest {
            process.kill();
        }
        self.event(
            "termpaper.stop",
            json!({ "asked": asked.is_ok(), "quit": quit, "killed": !quit || ended_rest, "settled": settled, "pid": process.pid }),
        );
        if update && quit {
            lock(&self.kept_runs).push(process);
        }
    }

    /// Whether the run asks `step` (asks).
    fn asks(&self, step: &checklist::Step) -> bool {
        asks(
            step,
            self.args.auto_only,
            self.manual.as_deref(),
            self.plan.as_ref(),
        )
    }

    fn line_of(&self, id: &str) -> Result<(usize, &checklist::Step), String> {
        self.check
            .steps
            .iter()
            .enumerate()
            .find(|(_, s)| s.id == id)
            .ok_or_else(|| format!("no step {id}"))
    }

    fn runner(&self) -> runner::Runner<'_> {
        runner::Runner {
            target: self,
            results: &self.results,
            platform: &self.platform,
            // The system clipboard is the owner's: only a list that says it uses it, run with no one at
            // the desktop (--auto-only).
            system_clipboard: self.check.system_clipboard && self.args.auto_only,
            vars: vec![
                ("run", self.stamp.clone()),
                ("platform", self.label.clone()),
                ("os", self.platform.os.clone()),
                // What an agent's shell added that Termpaper starts without (agent_env.rs), comma-separated.
                ("agentVariables", self.launch.remove_env.join(",")),
                // Termpaper's profile (harness.files makes its folders there).
                (
                    "profile",
                    self.launch.profile.to_string_lossy().into_owned(),
                ),
                // The check list's folder (its files beside it: harness/checks/assets/).
                (
                    "checks",
                    self.args
                        .check
                        .as_deref()
                        .and_then(|c| std::path::absolute(c).ok())
                        .and_then(|p| p.parent().map(|d| d.to_string_lossy().into_owned()))
                        .unwrap_or_default(),
                ),
            ],
        }
    }

    fn run_step(&self, id: &str) -> Result<runner::Outcome, String> {
        let (index, step) = self.line_of(id)?;
        // Not one this run takes: another platform's, a release step outside --release, or one that takes
        // the focus outside --allow-focus.
        if !step.here(&self.platform, self.args.release, self.args.allow_focus) {
            return Err(format!("step {id} is not run here"));
        }
        // A manual step runs only what says whether it applies here.
        if step.kind != Kind::Auto && (step.run.is_empty() || !self.asks(step)) {
            return Err(format!("step {id} is a manual one"));
        }
        // Termpaper gone mid-run (it crashed, or quit by itself): started again with the same profile,
        // so one exit fails one step, not every one after it.
        if !self.link.connected() && !*lock(&self.finished) {
            self.event("termpaper.revive", json!({ "before": id }));
            if let Err(e) = runner::Target::restart(self, false) {
                self.event(
                    "termpaper.revive.failed",
                    json!({ "before": id, "error": e }),
                );
            }
        }
        let outcome = self.runner().run(step);
        let mut lines = lock(&self.lines);
        let line = &mut lines[index];
        // A step run again keeps its earlier runs for the summary.
        if let Some(checks) = line.checks {
            let failures = std::mem::take(&mut line.failures);
            line.earlier.push((checks, failures));
        }
        line.checks = Some(outcome.checks);
        line.failures = outcome.failures.clone();
        line.shots.extend(outcome.shots.iter().cloned());
        drop(lines);
        self.write_summary();
        Ok(outcome)
    }

    fn record(&self, id: &str, answer: Answer) -> Result<Vec<String>, String> {
        answer.check()?;
        let (index, step) = self.line_of(id)?;
        if self.kept_answer(index).is_some() {
            return Err(format!(
                "step {id} was answered before the restart: its answer is kept"
            ));
        }
        if self.args.auto_only && step.kind == Kind::Manual {
            return Err(format!("step {id} is a manual one: not run (--auto-only)"));
        }
        if !self.asks(step) {
            return Err(format!(
                "step {id} is a manual one: {}",
                if self.manual.is_some() {
                    "not rechecked (--manual)"
                } else {
                    results::NOT_DUE
                }
            ));
        }
        let mut outcome = runner::Outcome::default();
        // A manual step is captured, and records, once the user has done it; an auto step did at its run.
        if step.kind == Kind::Manual && answer.verdict != "skip" {
            self.runner().finish(step, &mut outcome);
        }
        self.event("answer", json!({ "step": id, "answer": answer }));
        let mut lines = lock(&self.lines);
        lines[index].shots.extend(outcome.shots.iter().cloned());
        lines[index].answer = Some(answer);
        drop(lines);
        self.write_summary();
        Ok(outcome.shots)
    }

    fn write_summary(&self) {
        let hello = self.link.hello().unwrap_or(Value::Null);
        let termpaper = format!(
            "{} (version {}, pid {})",
            self.launch.program.display(),
            hello["version"].as_str().unwrap_or("?"),
            hello["pid"].as_u64().map_or("?".into(), |p| p.to_string())
        );
        let mut header = vec![
            (
                "Platform",
                format!(
                    "{} ({}{})",
                    self.label,
                    self.platform.os,
                    if self.platform.wsl { ", WSL" } else { "" }
                ),
            ),
            (
                "Check list",
                format!(
                    "{} ({})",
                    self.check.name,
                    self.args
                        .check
                        .as_deref()
                        .unwrap_or(Path::new(""))
                        .display()
                ),
            ),
            ("Run", self.stamp.clone()),
            (
                "Harness",
                format!(
                    "{} (features: {})",
                    env!("CARGO_PKG_VERSION"),
                    FEATURES.join(", ")
                ),
            ),
            (
                "Commit",
                match &self.commit {
                    Some((c, true)) => format!("{c} (with uncommitted changes)"),
                    Some((c, false)) => c.clone(),
                    None => "not known".into(),
                },
            ),
            ("Termpaper", termpaper),
            ("Profile", self.launch.profile.display().to_string()),
            (
                "User",
                if self.args.auto_only {
                    "none: the automatic steps only (--auto-only)".into()
                } else if self.fake_user.is_some() {
                    "scripted (--fake-user)".into()
                } else {
                    "by hand".to_string()
                },
            ),
        ];
        if let Some(ids) = &self.manual {
            header.push(("Manual", results::manual_header(ids)));
        }
        if let Some(kept) = &self.kept {
            header.push(("Resumed", resume::header(kept, &lock(&self.lines))));
        }
        header.push((
            "Selection",
            match &self.plan {
                _ if self.args.all => "every step (--all)".into(),
                Some(_) => {
                    "the regression schedule: active and due steps (--all runs every one)".into()
                }
                None => "every step (a scripted user's run)".into(),
            },
        ));
        let text = results::summary(
            &format!("{}: {}", self.check.title, self.label),
            &header,
            &lock(&self.lines),
        );
        let _ = lock(&self.results).write("summary.md", &text);
    }

    /// Ends the run: Termpaper quits, its log is copied, the profile the harness made is removed, the run's
    /// record dropped, and the summary written. Once. From the window's Finish (off the main thread) it
    /// waits for the action in flight, and the harness's own window is pictured too, where the platform
    /// can; at the harness's exit it waits for nothing. An exit with the run not finished and its window not
    /// closed (macOS's Quit & Reopen, after a permission) cuts it short: its profile and record are kept,
    /// and the harness started again takes it up (resume.rs).
    fn finish(&self, picture: Option<&tauri::WebviewWindow>) -> PathBuf {
        let how = if picture.is_some() || self.abandoned.load(Ordering::SeqCst) {
            End::Finished
        } else {
            End::CutShort
        };
        self.end(picture, how)
    }

    /// Cut short while it waits on the Mac's screen recording permission step: Quit & Reopen. macOS does
    /// not always open the harness again (on macOS 26 it quit one started by `open` from ssh and left it
    /// closed), so a helper does: once this process is gone it opens the app bundle with no arguments, which
    /// takes the run up, unless a harness is running by then (resume.rs `reopen_script`).
    fn reopen_after_permission(&self) {
        if !cfg!(target_os = "macos") || self.state.is_none() {
            return;
        }
        let log = std::fs::read_to_string(self.dir().join("log.jsonl")).unwrap_or_default();
        let Some(waiting) = resume::waiting_step(&log) else {
            return;
        };
        if !self
            .check
            .steps
            .iter()
            .any(|s| s.id == waiting && resume::asks_permission(s))
        {
            return;
        }
        let bundle = std::env::current_exe()
            .ok()
            .and_then(|exe| resume::app_bundle(&exe));
        let Some(bundle) = bundle else {
            self.event(
                "harness.reopen",
                json!({ "step": waiting, "error": "not run from an app bundle: not opened again" }),
            );
            return;
        };
        let started = spawn::helper("/bin/sh")
            .arg("-c")
            .arg(resume::reopen_script())
            .arg("termpaper-harness-reopen")
            .arg(std::process::id().to_string())
            .arg(&bundle)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        self.event(
            "harness.reopen",
            match started {
                Ok(child) => json!({ "step": waiting, "bundle": bundle, "helper": child.id(), "graceS": resume::REOPEN_GRACE_S }),
                Err(e) => json!({ "step": waiting, "error": e.to_string() }),
            },
        );
    }

    /// Start over, in a resumed run's window: the run ends, its saved answers left behind with its record
    /// and profile, and the harness starts again with the same arguments, a new run from the first step.
    fn start_over(&self) -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("the harness's program: {e}"))?;
        self.end(None, End::StartOver);
        spawn::helper(exe)
            .args(&self.record.args)
            .current_dir(&self.record.cwd)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("the harness did not start again: {e}"))
    }

    fn end(&self, picture: Option<&tauri::WebviewWindow>, how: End) -> PathBuf {
        let _turn = match picture {
            Some(_) => Some(lock(&self.actions)),
            None if how == End::StartOver => Some(lock(&self.actions)),
            None => self.actions.try_lock().ok(),
        };
        let mut finished = lock(&self.finished);
        if !*finished {
            *finished = true;
            if let Some(window) = picture {
                match own_picture(window)
                    .and_then(|png| lock(&self.results).write_bytes("harness.png", &png))
                {
                    Ok(()) => self.event("harness.picture", json!({ "path": "harness.png" })),
                    Err(e) => self.event("harness.picture", json!({ "error": e })),
                }
            }
            // The owner's clipboard as it was, however the run ended (a step that failed before its
            // restore, Finish, the harness closed): the clipboard methods saved it at their first set.
            if let Some(restored) = clipboard::restore_saved() {
                self.event(
                    "harness.clipboardRestored",
                    match restored {
                        Ok(r) => r,
                        Err(e) => json!({ "error": e }),
                    },
                );
            }
            // A sound harness.playSound started stops with the run (its file is in the profile).
            if let Some(player) = sound::stop() {
                self.event("harness.soundStopped", json!({ "player": player }));
            }
            self.stop_termpaper();
            let log = termpaper::log_of(&self.launch.profile);
            let copied = lock(&self.results).copy(&log, "termpaper.log");
            // The lines before Termpaper last moved its log aside (at 1 MB), when it did.
            let old = log.with_file_name("termpaper.log.old");
            if old.exists() {
                let _ = lock(&self.results).copy(&old, "termpaper.log.old");
            }
            match how {
                End::CutShort => {
                    self.event(
                        "run.interrupted",
                        json!({ "termpaperLog": copied.err(), "profile": format!("kept for the run's resume: {}", self.launch.profile.display()) }),
                    );
                    self.reopen_after_permission();
                }
                End::Finished | End::StartOver => {
                    self.drop_record();
                    let profile = self.remove_profile();
                    self.event(
                        "run.end",
                        json!({ "termpaperLog": copied.err(), "profile": profile, "startOver": how == End::StartOver }),
                    );
                }
            }
            self.write_summary();
        }
        self.dir()
    }

    /// Removes the profile the harness made for Termpaper, unless asked to keep it (--keep-profile) or
    /// given one (--profile); what became of it. Only a folder of the temp folder named as the harness
    /// names them, which exists and holds something. WebView2 may hold its files a moment after the exit.
    fn remove_profile(&self) -> String {
        let profile = &self.launch.profile;
        if self.args.profile.is_some() || self.args.keep_profile {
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
}

/// How a run ends (Session::end).
#[derive(Clone, Copy, Debug, PartialEq)]
enum End {
    /// Finish, or the window closed: done with.
    Finished,
    /// The harness quit with the run going: kept to be taken up again.
    CutShort,
    /// Start over: done with, and a new run started.
    StartOver,
}

impl runner::Target for Session {
    fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, termpaper_harness_protocol::RpcError> {
        self.link.request(method, params, timeout)
    }

    /// Quits Termpaper and starts it again. A start whose main window's page is never ready (seen on
    /// Windows: the page did not load in a minute, as if the last run's WebView2 still held the profile's
    /// folder) is stopped and tried once more, after a moment, before the step fails.
    fn restart(&self, update: bool) -> Result<Value, String> {
        let app = APP.get().ok_or("the harness is not up")?;
        // Linux and macOS: for an update Termpaper restarts in place, its shells kept (its program
        // executed in its own process: src-tauri/src/restart.rs). The same process comes back.
        if update && cfg!(unix) {
            self.link.forget_ready();
            self.link
                .request(
                    "app.quit",
                    json!({ "update": true }),
                    Duration::from_secs(5),
                )
                .map_err(|e| format!("Termpaper was not asked to restart: {}", e.message))?;
            if self.link.wait_ready("main", runner::READY_WAIT) {
                let pid = lock(&self.process).as_ref().map(|p| p.pid);
                return Ok(json!({ "pid": pid, "inPlace": true }));
            }
            return Err(
                "Termpaper restarted in place, and its main window's page was not ready".into(),
            );
        }
        let mut tries = Vec::new();
        for attempt in 1..=2 {
            self.stop_termpaper_as(update && attempt == 1);
            if attempt > 1 {
                std::thread::sleep(Duration::from_secs(3));
            }
            let pid = self.start_termpaper(app)?;
            if self.link.wait_ready("main", runner::READY_WAIT) {
                return Ok(json!({ "pid": pid, "tries": attempt }));
            }
            self.event("termpaper.not-ready", json!({ "pid": pid, "try": attempt }));
            tries.push(pid.to_string());
        }
        Err(format!(
            "Termpaper started twice (pids {}), and its main window's page was ready neither time",
            tries.join(", ")
        ))
    }

    /// Termpaper restarts by itself (app_restart): in place on Linux and macOS, its process the same; on
    /// Windows its holder starts the next run, in the same job, so the old process is kept (as after an
    /// update) until the run ends, and the new one is ended with that job.
    fn restart_by_click(&self, selector: &str) -> Result<Value, String> {
        self.link.forget_ready();
        // A restart in place can end this connection before the click's answer is sent (seen on Linux):
        // no answer is no failure by itself; the main window coming back is what counts.
        let pressed = self.link.request(
            "ui.click",
            json!({ "selector": selector }),
            Duration::from_secs(10),
        );
        let unanswered = pressed.err().map(|e| e.message);
        if cfg!(windows) {
            let process = lock(&self.process).take();
            if let Some(process) = process {
                if !process.wait(Duration::from_secs(40)) {
                    return Err(format!(
                        "Termpaper (pid {}) did not quit to restart",
                        process.pid
                    ));
                }
                process.settle_web_views(Duration::from_secs(10));
                self.event(
                    "termpaper.stop",
                    json!({ "restart": true, "pid": process.pid }),
                );
                lock(&self.kept_runs).push(process);
            }
        }
        if self.link.wait_ready("main", runner::READY_WAIT) {
            if cfg!(windows) {
                self.check_restart_held()?;
            }
            return Ok(json!({ "restarted": true, "clickUnanswered": unanswered }));
        }
        Err(match unanswered {
            Some(e) => format!("the restart button's press got no answer ({e}), and the main window's page was not ready after"),
            None => "Termpaper restarted, and its main window's page was not ready".into(),
        })
    }

    fn wait_ready(&self, label: &str, timeout: Duration) -> bool {
        self.link.wait_ready(label, timeout)
    }

    fn newest_window(&self) -> Option<String> {
        self.link.newest_window()
    }

    fn cpu_time(&self) -> Option<Duration> {
        lock(&self.process).as_ref().and_then(Process::cpu_time)
    }
}

impl Session {
    /// Windows, after a restart by the app's own button: its next run, started by the holder, is in the
    /// job of a run the harness keeps, so it ends with the harness run. One that is not (it left the job)
    /// would outlive the run: it is asked to quit, and the step fails saying so.
    fn check_restart_held(&self) -> Result<(), String> {
        let info = self
            .link
            .request("app.info", json!({}), Duration::from_secs(10))
            .map_err(|e| format!("the restarted Termpaper did not say its pid: {}", e.message))?;
        let Some(pid) = info["pid"].as_u64().map(|p| p as u32) else {
            return Err("the restarted Termpaper did not say its pid".into());
        };
        let held = lock(&self.kept_runs)
            .iter()
            .filter_map(|run| run.holds(pid))
            .collect::<Vec<_>>();
        self.event(
            "termpaper.restarted",
            json!({ "pid": pid, "held": held.contains(&true) }),
        );
        if held.is_empty() || held.contains(&true) {
            return Ok(());
        }
        // Asked to quit over its connection (never ended by a pid: see `Process::kill`).
        let _ = self
            .link
            .request("app.quit", json!({}), Duration::from_secs(5));
        Err(format!(
            "the restarted Termpaper (pid {pid}) is outside the harness's job, so it would outlive the run: asked to quit"
        ))
    }
}

/// Termpaper's environment in a check list's run: the list's `env`, and the memory recycle off
/// (TERMPAPER_RECYCLE_MB=0, src-tauri/src/recycle.rs) unless the list sets it, as the recycle checks do.
/// A recycle reloads a window's page as it pleases, and a run's windows count as idle, so it could take
/// the page a step's command waits on. Soak runs keep it (soak/engine.rs): it is part of what they test.
fn check_env(check: &CheckList) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = check.env.clone().into_iter().collect();
    if !check.env.contains_key("TERMPAPER_RECYCLE_MB") {
        env.push(("TERMPAPER_RECYCLE_MB".into(), "0".into()));
    }
    env
}

/// The folder a check list is in.
fn check_dir(path: &Path) -> Option<PathBuf> {
    std::path::absolute(path)
        .ok()?
        .parent()
        .map(Path::to_path_buf)
}

/// What the regression schedule reads for a check list at `path`: the history (results.rs's folders, from
/// this checkout, the main one and its worktrees, and --history), its commits, and the repository. A run
/// taken up (`resumed`: it, or for a plan every run in progress) is left out of the history, so it takes
/// the steps it took at its start.
fn regression_context(args: &Args, path: &Path, resumed: &[resume::Record]) -> regression::Context {
    let roots = check_dir(path).and_then(|d| regression::checkout_roots(&d));
    let dirs = regression::history_dirs(
        &args.results,
        roots.as_ref().map(|(_, main)| main.as_path()),
        &args.history,
    );
    let index = args.results.join("regression-index.json");
    let mut history =
        regression::load_history(&dirs, args.results.is_dir().then_some(index.as_path()));
    history.retain(|h| {
        !resumed
            .iter()
            .any(|r| h.platform == r.platform && h.check == r.name && h.stamp == r.stamp)
    });
    regression::Commits::new(&dirs).fill(&mut history);
    regression::Context {
        history,
        repo: roots.map(|(root, _)| regression::Repo::new(root)),
        now: SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64),
    }
}

/// --plan and --regression-report: the plan of each list (`path`, or every list in it), printed, or the
/// report written; the exit code (3: a single list with nothing to run).
fn plan_only(args: &Args, path: &Path) -> Result<i32, String> {
    let files: Vec<PathBuf> = if path.is_dir() {
        let mut files: Vec<PathBuf> = std::fs::read_dir(path)
            .map_err(|e| format!("{}: {e}", path.display()))?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                let name = p.file_name().unwrap_or_default().to_string_lossy();
                name.ends_with(".json") && !name.ends_with(".fake.json")
            })
            .collect();
        files.sort();
        files
    } else {
        vec![path.to_path_buf()]
    };
    let first = files.first().ok_or("no check lists there")?;
    let in_progress = resume::state_dir()
        .map(|s| resume::read_all(&s))
        .unwrap_or_default();
    let mut ctx = regression_context(args, first, &in_progress);
    let here = platform_label(args.platform.as_deref(), &Platform::here());
    let mut plans = Vec::new();
    for file in &files {
        let check = CheckList::load(file)?;
        if args.regression_report.is_some() {
            let labels: std::collections::BTreeSet<String> = ctx
                .history
                .iter()
                .filter(|r| r.check == check.name)
                .map(|r| r.platform.clone())
                .collect();
            for label in labels {
                plans.push(regression::plan(
                    &mut ctx,
                    &check,
                    file,
                    &label,
                    args.release,
                    args.allow_focus,
                    args.all,
                ));
            }
        } else {
            plans.push(regression::plan(
                &mut ctx,
                &check,
                file,
                &here,
                args.release,
                args.allow_focus,
                args.all,
            ));
        }
    }
    if let Some(report) = &args.regression_report {
        let dirs = regression::history_dirs(
            &args.results,
            check_dir(first)
                .and_then(|d| regression::checkout_roots(&d))
                .as_ref()
                .map(|(_, main)| main.as_path()),
            &args.history,
        );
        let checks: Vec<(CheckList, PathBuf)> = files
            .iter()
            .filter_map(|f| Some((CheckList::load(f).ok()?, f.clone())))
            .collect();
        let replayed = match &ctx.repo {
            Some(repo) => regression::replay(&ctx.history, &checks, &repo.root),
            None => Default::default(),
        };
        let text = regression::report(&plans, &replayed, &dirs, ctx.history.len(), ctx.now);
        std::fs::write(report, text).map_err(|e| format!("{}: {e}", report.display()))?;
        println!("{}", report.display());
        return Ok(0);
    }
    for plan in &plans {
        print!("{}", plan.listing());
    }
    Ok(if plans.len() == 1 && !plans[0].selected() {
        3
    } else {
        0
    })
}

/// --list-manual's output: a line per manual step, `id: title`.
pub(crate) fn manual_list(check: &CheckList) -> String {
    check
        .manual_steps()
        .map(|s| format!("{}: {}\n", s.id, s.title))
        .collect()
}

pub(crate) static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

type State<'a> = tauri::State<'a, Arc<Session>>;

/// Runs `f` off the main thread (a step waits on Termpaper), and gives its answer.
async fn blocking<T: Send + 'static>(
    session: Arc<Session>,
    f: impl FnOnce(&Session) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&session))
        .await
        .map_err(|e| e.to_string())?
}

/// What the page starts with: the check list, where the run is, and the scripted user, if any.
#[tauri::command]
fn harness_init(session: State) -> Value {
    json!({
        "check": session.check,
        "platform": session.label,
        "os": session.platform.os,
        "wsl": session.platform.wsl,
        "here": session.check.steps.iter().map(|s| s.here(&session.platform, session.args.release, session.args.allow_focus)).collect::<Vec<_>>(),
        "runDir": session.dir().to_string_lossy(),
        "termpaper": session.launch.program.to_string_lossy(),
        "profile": session.launch.profile.to_string_lossy(),
        "connected": session.link.connected(),
        "ready": session.link.ready(),
        "hello": session.link.hello(),
        "fakeUser": session.fake_user,
        "autoOnly": session.args.auto_only,
        "manual": session.manual,
        "notAsked": lock(&session.lines).iter().map(|l| {
            if l.focus_only && !l.skipped_here && !l.release_only {
                Some(results::TAKES_FOCUS)
            } else if l.kind != "manual" || l.skipped_here || l.release_only {
                None
            } else if l.not_run {
                Some(results::NOT_RUN)
            } else if l.not_rechecked {
                Some(results::NOT_RECHECKED)
            } else if l.not_due {
                Some(results::NOT_DUE)
            } else {
                None
            }
        }).collect::<Vec<_>>(),
        "regression": lock(&session.lines).iter().map(|l| l.regression.clone()).collect::<Vec<_>>(),
        // A run taken up after a restart (resume.rs): each step's kept answer, and where it goes on.
        "resumed": session.kept.as_ref().map(|k| json!({
            "kept": k.answers,
            "from": k.from,
            "asked": k.asked,
            "restarts": k.restarts + 1,
        })),
    })
}

#[tauri::command]
async fn harness_run_step(session: State<'_>, id: String) -> Result<runner::Outcome, String> {
    blocking(session.inner().clone(), move |s| {
        s.action(|s| s.run_step(&id))
    })
    .await
}

#[tauri::command]
async fn harness_record(
    session: State<'_>,
    id: String,
    answer: Answer,
) -> Result<Vec<String>, String> {
    blocking(session.inner().clone(), move |s| {
        s.action(|s| s.record(&id, answer))
    })
    .await
}

#[tauri::command]
async fn harness_finish(
    session: State<'_>,
    window: tauri::WebviewWindow,
) -> Result<String, String> {
    blocking(session.inner().clone(), move |s| {
        Ok(s.finish(Some(&window)).to_string_lossy().into_owned())
    })
    .await
}

/// The harness's own window as it shows, a PNG: on Windows its web view's DevTools screenshot. Not on
/// the main thread, which answers it.
#[cfg(windows)]
fn own_picture(window: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    use base64::Engine;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
    window
        .with_webview(move |webview| {
            let done = tx.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, json| {
                    let _ = done.send(result.map(|_| json).map_err(|e| e.to_string()));
                    Ok(())
                },
            ));
            // SAFETY: COM calls on the web view's own thread, inside with_webview; the HSTRINGs and
            // handler outlive the call.
            let sent = unsafe {
                webview.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        &HSTRING::from("Page.captureScreenshot"),
                        &HSTRING::from(r#"{"format":"png"}"#),
                        &handler,
                    )
                })
            };
            if let Err(e) = sent {
                let _ = tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    let json = rx
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "the web view did not answer".to_string())??;
    let shot: Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    base64::engine::general_purpose::STANDARD
        .decode(shot["data"].as_str().unwrap_or_default())
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn own_picture(_: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    Err("only on Windows".into())
}

/// A picture of the harness's window as it is now, as harness-<name>.png in the results (the scripted
/// user's, before each answer).
#[tauri::command]
async fn harness_picture(
    session: State<'_>,
    window: tauri::WebviewWindow,
    name: String,
) -> Result<String, String> {
    blocking(session.inner().clone(), move |s| {
        let file = format!("harness-{}.png", results::file_part(&name));
        let png = own_picture(&window)?;
        lock(&s.results).write_bytes(&file, &png)?;
        Ok(file)
    })
    .await
}

/// Start over, in a resumed run's window: the saved answers left behind, and the check started again from
/// its first step in a new harness (Session::start_over); this one quits.
#[tauri::command]
async fn harness_start_over(session: State<'_>, app: tauri::AppHandle) -> Result<(), String> {
    blocking(session.inner().clone(), |s| {
        if s.kept.is_none() {
            return Err("only a resumed run starts over".into());
        }
        s.start_over()
    })
    .await?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn harness_quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// Windows: no window of the harness's UI thread is activated, by anyone (as a self-test run's, in
/// src-tauri/src/self_test.rs): a CBT hook refuses each activation. Only in an --unfocused run.
#[cfg(windows)]
fn refuse_activation() {
    extern "system" {
        fn SetWindowsHookExW(
            id: i32,
            proc_: unsafe extern "system" fn(i32, usize, isize) -> isize,
            module: isize,
            thread: u32,
        ) -> isize;
        fn CallNextHookEx(hook: isize, code: i32, wparam: usize, lparam: isize) -> isize;
        fn GetCurrentThreadId() -> u32;
    }
    const WH_CBT: i32 = 5;
    const HCBT_ACTIVATE: i32 = 5;
    unsafe extern "system" fn hook(code: i32, wparam: usize, lparam: isize) -> isize {
        if code == HCBT_ACTIVATE {
            return 1;
        }
        CallNextHookEx(0, code, wparam, lparam)
    }
    // SAFETY: `hook` matches HOOKPROC and lives for the process; a thread hook needs no module. The
    // hook is meant to last as long as the UI thread, so its handle is never unhooked.
    unsafe {
        SetWindowsHookExW(WH_CBT, hook, 0, GetCurrentThreadId());
    }
}

/// The primary screen's work area, in logical pixels.
fn work_area(app: &tauri::AppHandle) -> Option<(f64, f64, f64, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    Some((
        area.position.x as f64 / scale,
        area.position.y as f64 / scale,
        area.size.width as f64 / scale,
        area.size.height as f64 / scale,
    ))
}

fn fail(why: &str) -> ! {
    eprintln!("termpaper-harness: {why}");
    std::process::exit(2);
}

/// The soak's window: what the run shows now, or None outside a soak run.
#[tauri::command]
fn soak_init(app: tauri::AppHandle) -> Option<Value> {
    app.try_state::<Arc<soak::engine::Soak>>()
        .map(|s| s.status_value())
}

/// Finish in a soak's window: the run stops early and writes its report, then the harness goes.
#[tauri::command]
fn soak_stop(app: tauri::AppHandle) -> Result<String, String> {
    let soak = app
        .try_state::<Arc<soak::engine::Soak>>()
        .ok_or("not a soak run")?;
    soak.stop_early("Finish, in the harness's window");
    Ok(soak.dir().to_string_lossy().into_owned())
}

/// What this build of the harness has, for `--features` and the summary. `no-window-helpers`: every
/// helper it starts on Windows has no console window (spawn.rs, 568cb05); the start scripts refuse a build
/// without it, as an older one opened a visible terminal window for each git it ran.
pub const FEATURES: &[&str] = &[
    "no-window-helpers",
    "regression-schedule",
    "manual-filter",
    "recycle-off-for-checks",
];

/// `--features`' output: a feature a line.
pub(crate) fn features_text() -> String {
    FEATURES.iter().map(|f| format!("{f}\n")).collect()
}

/// What the harness's start found of Windows' Redirection Guard (`redirection_guard`), for the results.
static HARNESS_GUARD: OnceLock<String> = OnceLock::new();

pub fn run() {
    let mut given: Vec<String> = std::env::args().skip(1).collect();
    let mut args = Args::parse();
    // What this build has: no window, nothing else read or started.
    if args.features {
        print!("{}", features_text());
        std::process::exit(0);
    }
    // A soak run's folder read again: no window.
    if let Some(dir) = &args.soak_report {
        match soak::engine::report_again(dir) {
            Ok((passed, path, first)) => {
                println!(
                    "{first}
{}",
                    path.display()
                );
                std::process::exit(if passed { 0 } else { 1 });
            }
            Err(e) => fail(&e),
        }
    }
    // A check list's manual steps listed: no window, and no Termpaper needed.
    if args.list_manual {
        let Some(path) = &args.check else {
            fail("--list-manual lists a check list's steps: give --check");
        };
        let check = CheckList::load(path).unwrap_or_else(|e| fail(&e));
        if let Err(e) = manual_filter(&args, &check) {
            fail(&e);
        }
        print!("{}", manual_list(&check));
        std::process::exit(0);
    }
    // The regression schedule's plan, or its report: no window.
    if args.plan || args.regression_report.is_some() {
        let Some(path) = args.check.clone() else {
            fail("--plan and --regression-report read check lists: give --check (a list, or their folder)");
        };
        std::process::exit(plan_only(&args, &path).unwrap_or_else(|e| fail(&e)));
    }
    // A run cut short (resume.rs): taken up when the harness starts with no check list (macOS reopens it with
    // no arguments), or with the same check list and options.
    let mut cwd = std::env::current_dir().unwrap_or_default();
    let resuming = match (&args.check, &args.soak) {
        (None, None) => match resume::state_dir().and_then(|s| resume::read_all(&s).pop()) {
            None => None,
            Some(record) => {
                if !resume::wait_gone(record.pid, Duration::from_secs(60)) {
                    fail(&format!(
                        "the run of {} cut short is still going (pid {}): {}",
                        record.name,
                        record.pid,
                        record.results.display()
                    ));
                }
                args = resume::args_of(&record).unwrap_or_else(|e| fail(&e));
                if let Err(e) = std::env::set_current_dir(&record.cwd) {
                    fail(&format!("{}: {e}", record.cwd.display()));
                }
                cwd = record.cwd.clone();
                given = record.args.clone();
                Some(record)
            }
        },
        (Some(_), None) => {
            let label = platform_label(args.platform.as_deref(), &Platform::here());
            let state = resume::state_dir();
            let found = resume::key(&args, &cwd, &label)
                .and_then(|key| resume::matching(&resume::read_all(state.as_deref()?), &key));
            match found {
                Some(record) if args.no_resume => {
                    if let Some(state) = &state {
                        resume::delete(state, &record);
                    }
                    None
                }
                // The same run, going in another harness: this one is a new run.
                Some(record) if resume::alive(record.pid) => None,
                found => found,
            }
        }
        _ => None,
    };
    let plan = match (&args.check, &args.soak) {
        (Some(check), None) => ("check list", check.clone()),
        (None, Some(soak)) => ("soak plan", soak.clone()),
        _ => fail(
            "give --check <check list> or --soak <plan>, one of them (no run cut short to take up)",
        ),
    };
    let Some(termpaper) = args.termpaper.clone() else {
        fail("no --termpaper");
    };
    for (what, path) in [plan, ("Termpaper", termpaper.clone())] {
        if !path.is_file() {
            fail(&format!("no {what} at {}", path.display()));
        }
    }
    if args.soak.is_some()
        && !(args.soak_minutes > 0.0
            && args.sample_minutes > 0.0
            && args.first_report_minutes > 0.0
            && args.report_minutes > 0.0
            && args.warmup_minutes >= 0.0)
    {
        fail("the soak's minutes are more than 0 (the warm-up's, 0 or more)");
    }
    // A --manual filter's mistakes, before any window opens.
    if args.manual.is_some() {
        let check = match &args.check {
            Some(path) => CheckList::load(path).unwrap_or_else(|e| fail(&e)),
            None => fail("--manual is for a check list's run, not --soak"),
        };
        if let Err(e) = manual_filter(&args, &check) {
            fail(&e);
        }
    }
    // The steps the run takes: the regression schedule's, unless --all or a scripted user's run.
    let check_plan = match &args.check {
        Some(path) if args.fake_user.is_none() => {
            let check = CheckList::load(path).unwrap_or_else(|e| fail(&e));
            let label = platform_label(args.platform.as_deref(), &Platform::here());
            let mut ctx = regression_context(&args, path, resuming.as_slice());
            let plan = regression::plan(
                &mut ctx,
                &check,
                path,
                &label,
                args.release,
                args.allow_focus,
                args.all,
            );
            eprint!("{}", plan.listing());
            if !plan.selected() {
                fail(&format!(
                    "{} on {label}: nothing to run, every step stable and not due (--all runs it)",
                    check.name
                ));
            }
            Some(plan)
        }
        _ => None,
    };
    // Windows' Redirection Guard, inherited from what started the harness (an agent's shell in a Termpaper
    // that had it): a check list's run starts again through the desktop shell, without it, so its
    // Termpaper and that Termpaper's panes are as when the user starts them. Not a scripted user's run,
    // whose caller follows this process.
    #[cfg(windows)]
    if args.check.is_some() && args.fake_user.is_none() {
        let outcome = redirection_guard::start_again_without_it(false);
        let _ = HARNESS_GUARD.set(outcome.log_line());
    }
    // A run of the automatic steps alone, or a soak, has no one at it: nothing of it takes the focus.
    args.unfocused |= args.auto_only || args.soak.is_some();
    #[cfg(target_os = "macos")]
    let unfocused = args.unfocused;
    let app_slot: Arc<OnceLock<tauri::AppHandle>> = Arc::default();
    let slot = app_slot.clone();
    // macOS: an unfocused run's harness does not activate itself as it finishes launching (tao's default).
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!unfocused);
    let app = builder
        .setup(move |app| {
            let handle = app.handle().clone();
            let _ = APP.set(handle.clone());
            let _ = slot.set(handle.clone());
            #[cfg(windows)]
            if args.unfocused {
                refuse_activation();
            }
            if let Some(plan) = &args.soak {
                let options = soak::engine::Options {
                    config: plan.clone(),
                    minutes: args.soak_minutes,
                    sample_min: args.sample_minutes,
                    first_report_min: args.first_report_minutes,
                    report_min: args.report_minutes,
                    warmup_min: args.warmup_minutes,
                };
                let soak = soak::engine::Soak::new(
                    options,
                    &args,
                    &termpaper,
                    slot.clone(),
                    work_area(&handle),
                )?;
                let b = soak.harness_bounds;
                tauri::WebviewWindowBuilder::new(
                    app,
                    "harness",
                    tauri::WebviewUrl::App("index.html".into()),
                )
                .title(format!(
                    "Termpaper harness: {} ({})",
                    soak.title(),
                    soak.label
                ))
                .inner_size(b.width, b.height)
                .position(b.x, b.y)
                .focused(false)
                .build()?;
                app.manage(soak.clone());
                soak.start();
                return Ok(());
            }
            let session = Arc::new(Session::new(
                args.clone(),
                check_plan.clone(),
                slot.clone(),
                work_area(&handle),
                Invocation {
                    args: given.clone(),
                    cwd: cwd.clone(),
                },
                resuming.clone(),
            )?);
            let b = session.harness_bounds;
            tauri::WebviewWindowBuilder::new(
                app,
                "harness",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title(format!(
                "Termpaper harness: {} ({})",
                session.check.title, session.label
            ))
            .inner_size(b.width, b.height)
            .position(b.x, b.y)
            .focused(!args.unfocused)
            .build()?;
            session.start_termpaper(&handle)?;
            app.manage(session);
            Ok(())
        })
        // The harness's window closed by hand: the run is abandoned, not cut short (finish).
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if let Some(session) = window.app_handle().try_state::<Arc<Session>>() {
                    session.abandoned.store(true, Ordering::SeqCst);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            harness_init,
            harness_run_step,
            harness_record,
            harness_finish,
            harness_picture,
            harness_start_over,
            harness_quit,
            soak_init,
            soak_stop
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| fail(&e.to_string()));
    // macOS: an unfocused run's harness is an accessory app, never brought to the front as it starts.
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        if unfocused {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        }
        app
    };
    let code = app.run_return(|app, event| {
        // However the harness ends, the Termpaper it started does too, and the run is written up.
        if let tauri::RunEvent::Exit = event {
            if let Some(session) = app.try_state::<Arc<Session>>() {
                session.finish(None);
            }
            if let Some(soak) = app.try_state::<Arc<soak::engine::Soak>>() {
                soak.finish();
            }
        }
    });
    // A soak's own verdict, however it ended (the harness's window closed by hand too): 0 passed, 1 failed.
    let verdict = soak::engine::EXIT.load(std::sync::atomic::Ordering::SeqCst);
    std::process::exit(if verdict >= 0 { verdict } else { code });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_platform_is_named_as_given_or_by_its_os() {
        let wsl = Platform {
            os: "linux".into(),
            wsl: true,
        };
        let mac = Platform {
            os: "macos".into(),
            wsl: false,
        };
        assert_eq!(platform_label(None, &wsl), "wsl");
        assert_eq!(platform_label(None, &mac), "macos");
        assert_eq!(platform_label(Some("linux"), &wsl), "linux");
        assert_eq!(platform_label(Some("../x"), &mac), "___x");
    }

    #[test]
    fn the_arguments_read_as_the_launch_scripts_give_them() {
        let args = Args::try_parse_from([
            "termpaper-harness",
            "--check",
            "harness/checks/smoke.json",
            "--termpaper",
            "tp.exe",
            "--results",
            "out",
            "--platform",
            "linux",
            "--unfocused",
            "--fake-user",
            "f.json",
            "--keep-profile",
            "--auto-only",
        ])
        .unwrap();
        assert!(args.auto_only);
        assert_eq!(args.check, Some(PathBuf::from("harness/checks/smoke.json")));
        assert_eq!(args.platform.as_deref(), Some("linux"));
        assert!(args.unfocused && args.keep_profile);
        let plain = Args::try_parse_from([
            "termpaper-harness",
            "--check",
            "c.json",
            "--termpaper",
            "tp",
        ])
        .unwrap();
        assert_eq!(plain.results, PathBuf::from("harness-results"));
        assert!(!plain.unfocused && plain.fake_user.is_none() && !plain.auto_only);
        assert!(plain.manual.is_none() && !plain.list_manual);
    }

    fn ui_design() -> (PathBuf, CheckList) {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../checks/ui-design.json");
        let check = CheckList::load(&path).unwrap();
        (path, check)
    }

    fn args_for(path: &Path, more: &[&str]) -> Args {
        let path = path.to_string_lossy().into_owned();
        let mut line = vec!["termpaper-harness", "--check", &path, "--termpaper", "tp"];
        line.extend_from_slice(more);
        Args::try_parse_from(line).unwrap()
    }

    #[test]
    fn allow_focus_is_parsed_and_its_steps_are_lined_apart() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../checks/full-screen.json");
        let check = CheckList::load(&path).unwrap();
        assert!(!args_for(&path, &[]).allow_focus);
        assert!(args_for(&path, &["--allow-focus"]).allow_focus);
        let mac = Platform {
            os: "macos".into(),
            wsl: false,
        };
        let windows = Platform {
            os: "windows".into(),
            wsl: false,
        };
        let line = |platform: &Platform, allow: bool| {
            step_lines(&check, platform, false, allow, true, None, None)
                .into_iter()
                .find(|l| l.id == "mac-bar-cover")
                .unwrap()
        };
        let held = line(&mac, false);
        assert!(held.focus_only && !held.skipped_here && !held.release_only);
        assert!(!line(&mac, true).focus_only);
        // Not on Windows at all: not here, not held.
        let elsewhere = line(&windows, false);
        assert!(elsewhere.skipped_here && !elsewhere.focus_only);
        // The others are not held.
        assert!(step_lines(&check, &mac, false, false, true, None, None)
            .iter()
            .filter(|l| l.id != "mac-bar-cover")
            .all(|l| !l.focus_only));
    }

    #[test]
    fn a_manual_filter_is_checked_at_the_start() {
        let (path, check) = ui_design();
        let args = args_for(&path, &["--manual", "cursor-look,tabs-look", "--release"]);
        assert_eq!(
            manual_filter(&args, &check).unwrap(),
            Some(vec!["cursor-look".to_string(), "tabs-look".to_string()])
        );
        assert_eq!(manual_filter(&args_for(&path, &[]), &check).unwrap(), None);
        // An unknown id names the check's manual steps.
        let err = manual_filter(&args_for(&path, &["--manual", "cursor-lok"]), &check).unwrap_err();
        let all: Vec<&str> = check.manual_steps().map(|s| s.id.as_str()).collect();
        assert!(
            err.contains("\"cursor-lok\"")
                && err.ends_with(&format!("its manual steps: {}", all.join(", "))),
            "{err}"
        );
        // An automatic step's id is not a manual one.
        let auto = check.steps.iter().find(|s| s.kind == Kind::Auto).unwrap();
        assert!(manual_filter(&args_for(&path, &["--manual", &auto.id]), &check).is_err());
        let err = manual_filter(
            &args_for(&path, &["--manual", "cursor-look", "--auto-only"]),
            &check,
        )
        .unwrap_err();
        assert!(err.contains("--auto-only"), "{err}");
    }

    #[test]
    fn a_manual_filter_asks_its_steps_and_runs_every_automatic_one() {
        let (_, check) = ui_design();
        let windows = Platform {
            os: "windows".into(),
            wsl: false,
        };
        let manual = ["cursor-look".to_string()];
        let lines = step_lines(&check, &windows, false, false, false, Some(&manual), None);
        for (step, line) in check.steps.iter().zip(&lines) {
            let named = step.id == "cursor-look";
            assert_eq!(
                asks(step, false, Some(&manual), None),
                step.kind == Kind::Auto || named
            );
            assert_eq!(
                line.not_rechecked,
                step.kind == Kind::Manual && !named,
                "{}",
                step.id
            );
            assert!(!line.not_run);
        }
        // Without a filter, or under --auto-only, nothing is "not rechecked".
        assert!(
            step_lines(&check, &windows, false, false, false, None, None)
                .iter()
                .all(|l| !l.not_rechecked)
        );
        assert!(step_lines(&check, &windows, false, false, true, None, None)
            .iter()
            .all(|l| !l.not_rechecked && (l.kind == "auto" || l.not_run)));
        // The summary: the others not rechecked, neither failed nor unanswered.
        let mut lines = lines;
        for line in lines.iter_mut().filter(|l| !l.not_rechecked) {
            line.answer = Some(Answer {
                verdict: "pass".into(),
                choice: None,
                text: None,
                note: None,
            });
        }
        let here = |l: &&StepLine| !l.skipped_here && !l.release_only;
        let others = lines
            .iter()
            .filter(here)
            .filter(|l| l.not_rechecked)
            .count();
        let asked = lines.iter().filter(here).count() - others;
        let text = results::summary(
            "UI design: windows",
            &[("Manual", results::manual_header(&manual))],
            &lines,
        );
        assert!(text.contains("- **Manual:** cursor-look only"), "{text}");
        assert!(
            text.contains(&format!(
                "{asked} passed, 0 failed, 0 skipped, 0 not answered, of {asked} ({others} manual: not rechecked (--manual)"
            )),
            "{text}"
        );
        assert!(
            text.contains("(tabs-look) | manual | not rechecked |"),
            "{text}"
        );
    }

    #[test]
    fn a_check_run_has_the_recycle_off_unless_its_list_tests_it() {
        let checks = Path::new(env!("CARGO_MANIFEST_DIR")).join("../checks");
        let smoke = CheckList::load(&checks.join("smoke.json")).unwrap();
        assert!(check_env(&smoke).contains(&("TERMPAPER_RECYCLE_MB".into(), "0".into())));
        let recycle = CheckList::load(&checks.join("recycle.json")).unwrap();
        let env = check_env(&recycle);
        let set: Vec<&(String, String)> = env
            .iter()
            .filter(|(k, _)| k == "TERMPAPER_RECYCLE_MB")
            .collect();
        assert_eq!(
            set,
            [&("TERMPAPER_RECYCLE_MB".to_string(), "40".to_string())]
        );
    }

    #[test]
    fn the_build_says_it_has_the_no_window_helpers() {
        let args = Args::try_parse_from(["termpaper-harness", "--features"]).unwrap();
        assert!(args.features && args.check.is_none() && args.termpaper.is_none());
        let text = features_text();
        assert!(text.lines().any(|l| l == "no-window-helpers"), "{text}");
        assert_eq!(text.lines().count(), FEATURES.len());
        assert!(text.ends_with('\n'));
    }

    #[test]
    fn the_manual_steps_are_listed_by_id_and_title() {
        let (_, check) = ui_design();
        let list = manual_list(&check);
        let lines: Vec<&str> = list.lines().collect();
        assert_eq!(lines.len(), check.manual_steps().count());
        let cursor = check.steps.iter().find(|s| s.id == "cursor-look").unwrap();
        assert!(lines.contains(&format!("cursor-look: {}", cursor.title).as_str()));
        let args = args_for(Path::new("c.json"), &["--list-manual", "--manual", "a,b"]);
        assert!(args.list_manual);
        assert_eq!(args.manual, Some(vec!["a".to_string(), "b".to_string()]));
    }
}
