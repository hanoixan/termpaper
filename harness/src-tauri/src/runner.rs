//! Running a step: an auto step's commands in order (Termpaper's methods over the connection, the
//! harness's own here), each logged with its result and its automatic check (`expect`); then the
//! windows the step names captured, and what it records logged. A command that fails stops the step's
//! later commands, unless it is optional.

use crate::checklist::{self, Command, Record, ShotWindows, Step};
use crate::results::{loggable, Results};
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use termpaper_harness_protocol::RpcError;

/// How long a command's response is waited for, by default.
pub const COMMAND_WAIT: Duration = Duration::from_secs(30);
/// What a command that waits itself (timeoutMs) is given beyond its own wait.
pub const COMMAND_GRACE: Duration = Duration::from_secs(15);
/// How long harness.waitReady and a restart wait for a window's page, by default.
pub const READY_WAIT: Duration = Duration::from_secs(60);

/// What the runner drives: Termpaper over the connection, and the harness's own actions.
pub trait Target: Sync {
    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, RpcError>;
    /// Quits Termpaper (`update`: as for an update, its windows saved to come back), starts it again with
    /// the same profile, and waits for its main window.
    fn restart(&self, update: bool) -> Result<Value, String>;
    /// Presses the button `selector` names in Termpaper's main window (Settings' Restart Termpaper), which
    /// restarts Termpaper by itself, and waits for its main window to come back.
    fn restart_by_click(&self, selector: &str) -> Result<Value, String> {
        Err(format!(
            "this target cannot restart by a click on {selector}"
        ))
    }
    fn wait_ready(&self, label: &str, timeout: Duration) -> bool;
    /// The window that became ready last, other than the main one.
    fn newest_window(&self) -> Option<String>;
    /// The CPU time Termpaper and its web views have used so far, where it can be read.
    fn cpu_time(&self) -> Option<Duration> {
        None
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandOutcome {
    pub method: String,
    pub ok: bool,
    pub ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Whether the result matched `expect`, when the command has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub commands: Vec<CommandOutcome>,
    pub shots: Vec<String>,
    /// Automatic checks passed, and how many there were (each command's success and each expect).
    pub checks: (usize, usize),
    pub failures: Vec<String>,
    /// Why the step does not apply here: a `require` command failed. It is skipped, not failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_here: Option<String>,
}

impl Outcome {
    pub fn ok(&self) -> bool {
        self.failures.is_empty()
    }
}

/// Why `text` cannot be sent: a `{{name}}` in it that has no value now.
fn unfilled(text: &str) -> Option<String> {
    let start = text.find("{{")?;
    let end = text[start..].find("}}")? + start + 2;
    let name = &text[start..end];
    Some(if name == "{{newestWindow}}" {
        "no window has opened in this run ({{newestWindow}} has no value)".to_string()
    } else {
        format!("{name} has no value")
    })
}

/// A command's failure, its `note` (what the failure means) first when it has one.
fn noted(command: &Command, failure: String) -> String {
    match &command.note {
        Some(note) => format!("{note} ({failure})"),
        None => failure,
    }
}

/// The text an `expect` is matched against: a string result, else its `text` or `match`, else the JSON.
pub fn text_of(result: &Value) -> String {
    match result {
        Value::String(s) => s.clone(),
        _ => ["text", "match"]
            .iter()
            .find_map(|k| result[*k].as_str().map(str::to_string))
            .unwrap_or_else(|| result.to_string()),
    }
}

/// Whether `name` is a plain file or folder name: no separator, no `..`, no drive.
fn plain_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', ':', '\0'])
}

/// harness.files: the folder `dir` of Termpaper's profile, made again (emptied first) with its files, each
/// copied from a file (`copy`: its name to the source's path) or written (`write`: its name to its text).
/// Names are plain names: everything stays in the profile, which the harness removes after the run.
fn files_in(profile: &std::path::Path, params: &Value) -> Result<Value, String> {
    let name = params["dir"].as_str().ok_or("harness.files needs a dir")?;
    if !plain_name(name) {
        return Err(format!(
            "harness.files: {name:?} is not a plain folder name"
        ));
    }
    let dir = profile.join(name);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut made = Vec::new();
    for (key, write) in [("copy", false), ("write", true)] {
        for (file, what) in params[key].as_object().into_iter().flatten() {
            if !plain_name(file) {
                return Err(format!("harness.files: {file:?} is not a plain file name"));
            }
            let what = what
                .as_str()
                .ok_or_else(|| format!("harness.files: {file}'s {key} is not text"))?;
            let to = dir.join(file);
            let done = if write {
                std::fs::write(&to, what)
            } else {
                std::fs::copy(what, &to).map(|_| ())
            };
            done.map_err(|e| format!("{}: {e}", to.display()))?;
            made.push(file.clone());
        }
    }
    made.sort();
    Ok(json!({ "dir": dir.to_string_lossy(), "files": made }))
}

/// The windows' labels, places and sizes as `harness.rememberWindows` read them (x, y, width, height),
/// for a later `harness.windowsAsRemembered`: across Termpaper's restarts, whoever moved them last.
static REMEMBERED: Mutex<Vec<(String, [f64; 4])>> = Mutex::new(Vec::new());

/// Each window's label, place and size in a window.list result.
fn places(list: &Value) -> Vec<(String, [f64; 4])> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| {
            Some((
                w["label"].as_str().unwrap_or_default().to_string(),
                [
                    w["x"].as_f64()?,
                    w["y"].as_f64()?,
                    w["width"].as_f64()?,
                    w["height"].as_f64()?,
                ],
            ))
        })
        .collect()
}

/// The offsets (x, y, width, height: now less remembered) of each remembered window from the window that
/// is it now, paired one to one, the pairing with the smallest largest offset: every remembered window
/// has a window of its own, so two at one place fail. Not by label: a restore puts a saved window in
/// whichever window it opens first, the main one included (the Windows run of hand check 6 restored the
/// second window's place and tabs into main), and a set's load makes new labels. Err where the counts
/// differ, or an offset is over `tolerance`.
fn as_remembered(
    remembered: &[(String, [f64; 4])],
    now: &[(String, [f64; 4])],
    tolerance: f64,
) -> Result<Vec<Value>, String> {
    if remembered.len() != now.len() {
        return Err(format!(
            "{} windows remembered, {} now: {now:?}",
            remembered.len(),
            now.len()
        ));
    }
    let offset = |w: &[f64; 4], g: &[f64; 4]| -> [f64; 4] {
        [g[0] - w[0], g[1] - w[1], g[2] - w[2], g[3] - w[3]]
    };
    let worst = |o: &[f64; 4]| o.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    // Every pairing of the remembered windows with those now.
    let mut order: Vec<usize> = (0..now.len()).collect();
    let mut best: Option<(f64, Vec<usize>)> = None;
    permute(&mut order, 0, &mut |p: &[usize]| {
        let largest = remembered
            .iter()
            .zip(p)
            .map(|((_, w), &j)| worst(&offset(w, &now[j].1)))
            .fold(0.0f64, f64::max);
        if best.as_ref().is_none_or(|(b, _)| largest < *b) {
            best = Some((largest, p.to_vec()));
        }
    });
    let (largest, pairing) = best.ok_or_else(|| format!("no pairing of the windows: {now:?}"))?;
    let offsets: Vec<Value> = remembered
        .iter()
        .zip(&pairing)
        .map(|((label, w), &j)| {
            json!({ "remembered": label, "now": now[j].0, "at": now[j].1, "offset": offset(w, &now[j].1) })
        })
        .collect();
    if largest > tolerance {
        return Err(format!(
            "a window is {largest} px from where it was remembered (within {tolerance}): {}",
            Value::Array(offsets.clone())
        ));
    }
    Ok(offsets)
}

/// Calls `each` with every order of `items[from..]` after `items[..from]`.
fn permute(items: &mut Vec<usize>, from: usize, each: &mut impl FnMut(&[usize])) {
    if from + 1 >= items.len() {
        each(items);
        return;
    }
    for i in from..items.len() {
        items.swap(from, i);
        permute(items, from + 1, each);
        items.swap(from, i);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub struct Runner<'a> {
    pub target: &'a dyn Target,
    pub results: &'a Mutex<Results>,
    pub platform: &'a checklist::Platform,
    /// The run may use the system clipboard (the list says it does, under --auto-only).
    pub system_clipboard: bool,
    /// `{{run}}`, `{{platform}}` and the like, for commands' params and expects.
    pub vars: Vec<(&'static str, String)>,
}

impl Runner<'_> {
    /// The names filled into commands. `newestWindow` has a value only once a window other than the main
    /// one has opened: a command naming it before then fails, never reaching another window.
    fn vars(&self) -> Vec<(&str, String)> {
        let mut vars: Vec<(&str, String)> = self.vars.clone();
        if let Some(newest) = self.target.newest_window() {
            vars.push(("newestWindow", newest));
        }
        vars
    }

    /// Termpaper's profile, from the run's `{{profile}}`.
    fn profile(&self) -> Option<std::path::PathBuf> {
        self.vars
            .iter()
            .find(|(name, _)| *name == "profile")
            .map(|(_, p)| std::path::PathBuf::from(p))
    }

    fn event(&self, kind: &str, fields: Value) {
        lock(self.results).event(kind, fields);
    }

    /// An auto step's run: its commands, and its captures before and after.
    pub fn run(&self, step: &Step) -> Outcome {
        let mut outcome = Outcome::default();
        self.event("step.run", json!({ "step": step.id }));
        // A window the step opens is one newer than this.
        let known = self.target.newest_window();
        if let Some(shots) = step.shots.as_ref().filter(|s| s.before) {
            self.shoot(step, &shots.windows, "before", &mut outcome);
        }
        for command in step.run.iter().filter(|c| c.applies(self.platform)) {
            let before = outcome.checks;
            let done = self.command(step, command, &known, &mut outcome);
            // Termpaper not there to ask is a failure, not a requirement unmet.
            let unreachable = outcome.failures.last().is_some_and(|f| {
                f.contains("not connected") || f.contains("the connection closed")
            });
            if !done && command.require && !unreachable {
                // Not a failure: what the step needs is not on this machine.
                outcome.checks = before;
                outcome.not_here = outcome.failures.pop();
                break;
            }
            if !done && !command.optional {
                break;
            }
        }
        // A required step never ends "not here": its not running is a failure (checklist.rs `required`).
        if let Some(why) = &step.required {
            if let Some(unmet) = outcome.not_here.take() {
                outcome
                    .failures
                    .push(format!("a required step did not run ({why}): {unmet}"));
            }
        }
        self.finish(step, &mut outcome);
        self.event(
            "step.ran",
            json!({ "step": step.id, "ok": outcome.ok(), "checks": [outcome.checks.0, outcome.checks.1], "failures": outcome.failures, "notHere": outcome.not_here }),
        );
        outcome
    }

    /// A step done (an auto step run, or a manual step answered): its captures after, and what it records.
    pub fn finish(&self, step: &Step, outcome: &mut Outcome) {
        if let Some(shots) = &step.shots {
            self.shoot(step, &shots.windows, "after", outcome);
        }
        for record in &step.record {
            self.record(step, *record);
        }
    }

    /// One command; whether it succeeded (its expect included).
    fn command(
        &self,
        step: &Step,
        command: &Command,
        known: &Option<String>,
        outcome: &mut Outcome,
    ) -> bool {
        let vars = self.vars();
        let params = checklist::interpolate(&command.params, &vars);
        let started = Instant::now();
        let unfilled = unfilled(&params.to_string()).or_else(|| {
            command
                .expect
                .as_deref()
                .and_then(|e| unfilled(&checklist::interpolate_text(e, &vars)))
        });
        let result = match unfilled {
            Some(why) => Err(why),
            None => self.call(
                step,
                &command.method,
                &params,
                command.timeout_ms,
                known,
                outcome,
            ),
        };
        let ms = started.elapsed().as_millis() as u64;
        let mut done = CommandOutcome {
            method: command.method.clone(),
            ok: result.is_ok(),
            ms,
            ..CommandOutcome::default()
        };
        outcome.checks.1 += 1;
        match &result {
            Ok(value) => {
                outcome.checks.0 += 1;
                if let Some(expect) = &command.expect {
                    let pattern = checklist::interpolate_text(expect, &vars);
                    let matched =
                        regex::Regex::new(&pattern).is_ok_and(|re| re.is_match(&text_of(value)));
                    outcome.checks.1 += 1;
                    if matched {
                        outcome.checks.0 += 1;
                    } else {
                        outcome.failures.push(noted(
                            command,
                            format!("{}: the result does not match /{pattern}/", command.method),
                        ));
                    }
                    done.expected = Some(matched);
                }
            }
            Err(e) => {
                done.error = Some(e.clone());
                outcome
                    .failures
                    .push(noted(command, format!("{}: {e}", command.method)));
            }
        }
        self.event(
            "command",
            json!({
                "step": step.id,
                "method": command.method,
                "params": params,
                "ok": done.ok,
                "ms": ms,
                "result": result.as_ref().map(loggable).unwrap_or(Value::Null),
                "error": done.error,
                "expect": command.expect,
                "expected": done.expected,
            }),
        );
        let succeeded = done.ok && done.expected != Some(false);
        outcome.commands.push(done);
        succeeded
    }

    fn call(
        &self,
        step: &Step,
        method: &str,
        params: &Value,
        timeout_ms: Option<u64>,
        known: &Option<String>,
        outcome: &mut Outcome,
    ) -> Result<Value, String> {
        let own_wait = params["timeoutMs"].as_u64().map(Duration::from_millis);
        let timeout = timeout_ms
            .map(Duration::from_millis)
            .unwrap_or_else(|| own_wait.map_or(COMMAND_WAIT, |w| w + COMMAND_GRACE));
        match method {
            "harness.restart" => match params["click"].as_str() {
                Some(selector) => self.target.restart_by_click(selector),
                None => self.target.restart(params["update"] == json!(true)),
            },
            // Where the windows are now, kept for harness.windowsAsRemembered.
            // Where Termpaper cannot place windows (app.info's positions false: Wayland without KWin),
            // `wherePlaced` leaves the windows' places alone: nothing to remember or to check.
            "harness.rememberWindows" | "harness.windowsAsRemembered"
                if params["wherePlaced"] == json!(true)
                    && self
                        .target
                        .request("app.info", json!({}), timeout)
                        .map_err(|e| e.to_string())?["positions"]
                        != json!(true) =>
            {
                Ok(
                    json!({ "notHere": "this platform places no window (app.info: positions false)" }),
                )
            }
            "harness.rememberWindows" => {
                let list = self
                    .target
                    .request("window.list", json!({}), timeout)
                    .map_err(|e| e.to_string())?;
                let now = places(&list);
                if now.is_empty() {
                    return Err("no window's place could be read".into());
                }
                let shown: Vec<Value> = now
                    .iter()
                    .map(|(l, p)| json!({ "label": l, "at": p }))
                    .collect();
                *lock(&REMEMBERED) = now;
                Ok(json!({ "remembered": shown }))
            }
            // The windows where harness.rememberWindows found them: each its own, within `tolerance`
            // (1 px: every platform restored them to the pixel in the hand checks); the offsets logged.
            "harness.windowsAsRemembered" => {
                let remembered = lock(&REMEMBERED).clone();
                if remembered.is_empty() {
                    return Err("nothing remembered (harness.rememberWindows first)".into());
                }
                let list = self
                    .target
                    .request("window.list", json!({}), timeout)
                    .map_err(|e| e.to_string())?;
                let now = places(&list);
                let offsets = as_remembered(
                    &remembered,
                    &now,
                    params["tolerance"].as_f64().unwrap_or(1.0),
                )?;
                Ok(json!({ "offsets": offsets }))
            }
            // Whether this run may use the system clipboard: a step's requirement (`require`).
            "harness.systemClipboard" | "harness.clipboardSet" | "harness.clipboardGet"
                if !self.system_clipboard =>
            {
                Err("the system clipboard is the owner's: used only by a list with systemClipboard, under --auto-only".into())
            }
            "harness.systemClipboard" => Ok(json!({ "systemClipboard": true })),
            // The system clipboard, as another program than Termpaper sets and reads it (clipboard.rs).
            "harness.clipboardSet" => crate::clipboard::set(
                params["text"]
                    .as_str()
                    .ok_or("harness.clipboardSet needs a text")?,
            ),
            "harness.clipboardGet" => crate::clipboard::get(),
            "harness.clipboardRestore" => crate::clipboard::restore(),
            "harness.files" => {
                let profile = self
                    .profile()
                    .ok_or("harness.files: the run has no profile")?;
                files_in(&profile, params)
            }
            // Termpaper's CPU use over `sampleMs` (2 s by default), as a percentage of one core.
            "harness.cpu" => {
                let ms = params["sampleMs"].as_u64().unwrap_or(2000).clamp(100, 60_000);
                let before = self
                    .target
                    .cpu_time()
                    .ok_or("Termpaper's CPU time cannot be read here")?;
                let started = Instant::now();
                std::thread::sleep(Duration::from_millis(ms));
                let after = self.target.cpu_time().ok_or("Termpaper's CPU time went")?;
                let used = after.saturating_sub(before).as_secs_f64();
                let percent = 100.0 * used / started.elapsed().as_secs_f64();
                Ok(json!({ "cpuPercent": (percent * 10.0).round() / 10.0, "sampleMs": ms }))
            }
            "harness.wait" => {
                std::thread::sleep(Duration::from_millis(params["ms"].as_u64().unwrap_or(1000)));
                Ok(Value::Null)
            }
            // A beat (beat.rs) played through the system's default output, not waited for (sound.rs):
            // `seconds` long (6), its loudest at `volume` (0 to 1, 0.5). The file goes in Termpaper's
            // profile, which the harness removes after the run, or else beside the run's results.
            "harness.playSound" => {
                let seconds = params["seconds"]
                    .as_f64()
                    .unwrap_or(6.0)
                    .clamp(0.5, crate::beat::LONGEST);
                let volume = params["volume"].as_f64().unwrap_or(0.5).clamp(0.0, 1.0);
                let dir = self
                    .profile()
                    .filter(|p| p.is_dir())
                    .unwrap_or_else(|| lock(self.results).dir().to_path_buf());
                let path = dir.join("harness-beat.wav");
                // A sound still playing from this file stops before it is written again.
                crate::sound::stop();
                std::fs::write(&path, crate::beat::beat_wav(seconds, volume))
                    .map_err(|e| format!("{}: {e}", path.display()))?;
                let player = crate::sound::play(&path)?;
                Ok(
                    json!({ "playing": true, "seconds": seconds, "volume": volume, "player": player, "path": path.to_string_lossy() }),
                )
            }
            "harness.stopSound" => {
                let stopped = crate::sound::stop();
                Ok(json!({ "stopped": stopped.is_some(), "player": stopped }))
            }
            // newWindow: a window opened since the step began, whatever its label.
            "harness.waitReady" if params["newWindow"] == json!(true) => {
                let wait = own_wait.unwrap_or(READY_WAIT);
                let until = Instant::now() + wait;
                loop {
                    match self.target.newest_window() {
                        Some(label) if Some(&label) != known.as_ref() => {
                            return Ok(json!({ "ready": label }))
                        }
                        _ if Instant::now() >= until => {
                            return Err(format!(
                                "no new window's page was ready in {} ms",
                                wait.as_millis()
                            ))
                        }
                        _ => std::thread::sleep(Duration::from_millis(100)),
                    }
                }
            }
            "harness.waitReady" => {
                let label = params["window"].as_str().unwrap_or("main");
                let wait = own_wait.unwrap_or(READY_WAIT);
                if self.target.wait_ready(label, wait) {
                    Ok(json!({ "ready": label }))
                } else {
                    Err(format!(
                        "window {label}'s page was not ready in {} ms",
                        wait.as_millis()
                    ))
                }
            }
            "harness.shot" => {
                let label = params["window"].as_str().unwrap_or("main").to_string();
                let before = outcome.shots.len();
                self.shoot(step, &ShotWindows::One(label), "now", outcome);
                match outcome.shots.get(before) {
                    Some(path) => Ok(json!({ "shot": path })),
                    None => Err("no capture".into()),
                }
            }
            // What covers the bar in macOS's full screen title bar window: its capture of the bar's place
            // (`png`, Base64) saved in shots/ as the step's, its path in the result instead.
            "window.barCover" => {
                let mut result = self
                    .target
                    .request(method, params.clone(), timeout)
                    .map_err(|e| e.message)?;
                if let Some(encoded) = result.get("png").and_then(Value::as_str) {
                    let saved = base64::engine::general_purpose::STANDARD
                        .decode(encoded)
                        .map_err(|e| e.to_string())
                        .and_then(|png| lock(self.results).shot(&step.id, "bar-cover", &png));
                    if let Some(fields) = result.as_object_mut() {
                        fields.remove("png");
                    }
                    match saved {
                        Ok(path) => {
                            self.event(
                                "shot",
                                json!({ "step": step.id, "window": "bar-cover", "when": "now", "path": path }),
                            );
                            outcome.shots.push(path.clone());
                            result["shot"] = json!(path);
                        }
                        Err(e) => result["shotError"] = json!(e),
                    }
                }
                Ok(result)
            }
            // Termpaper's last window goes only when the step says so (`last`): it would quit Termpaper.
            "window.close" if params["last"] != json!(true) => {
                let label = params["window"].as_str().unwrap_or("main");
                let open = self
                    .target
                    .request("window.list", json!({}), COMMAND_WAIT)
                    .map_err(|e| e.message)?;
                let others = open.as_array().map_or(0, |ws| {
                    ws.iter().filter(|w| w["label"] != json!(label)).count()
                });
                if others == 0 {
                    return Err(format!(
                        "window {label} is Termpaper's last window: not closed (a step that means to close it says \"last\": true)"
                    ));
                }
                self.target
                    .request(method, params.clone(), timeout)
                    .map_err(|e| e.message)
            }
            _ => self
                .target
                .request(method, params.clone(), timeout)
                .map_err(|e| e.message),
        }
    }

    /// The labels `windows` names: "all" is every window Termpaper has now.
    fn labels(&self, windows: &ShotWindows) -> Vec<String> {
        let vars = self.vars();
        match windows {
            ShotWindows::One(all) if all == "all" => self
                .target
                .request("window.list", json!({}), COMMAND_WAIT)
                .ok()
                .and_then(|list| {
                    list.as_array().map(|ws| {
                        ws.iter()
                            .filter_map(|w| w["label"].as_str().map(str::to_string))
                            .collect()
                    })
                })
                .unwrap_or_else(|| vec!["main".into()]),
            ShotWindows::One(label) => vec![checklist::interpolate_text(label, &vars)],
            ShotWindows::Some(labels) => labels
                .iter()
                .map(|l| checklist::interpolate_text(l, &vars))
                .collect(),
        }
    }

    /// Captures each window `windows` names into shots/; a capture that fails is logged, not fatal.
    fn shoot(&self, step: &Step, windows: &ShotWindows, when: &str, outcome: &mut Outcome) {
        for label in self.labels(windows) {
            if let Some(why) = unfilled(&label) {
                self.event(
                    "shot.failed",
                    json!({ "step": step.id, "window": label, "when": when, "error": why }),
                );
                continue;
            }
            let shot = self
                .target
                .request("window.capture", json!({ "window": label }), COMMAND_WAIT)
                .map_err(|e| e.to_string())
                .and_then(|r| {
                    let png = base64::engine::general_purpose::STANDARD
                        .decode(r["png"].as_str().unwrap_or_default())
                        .map_err(|e| e.to_string())?;
                    let path = lock(self.results).shot(&step.id, &label, &png)?;
                    Ok((path, r["width"].clone(), r["height"].clone()))
                });
            match shot {
                Ok((path, width, height)) => {
                    self.event(
                        "shot",
                        json!({ "step": step.id, "window": label, "when": when, "path": path, "width": width, "height": height }),
                    );
                    outcome.shots.push(path);
                }
                Err(e) => self.event(
                    "shot.failed",
                    json!({ "step": step.id, "window": label, "when": when, "error": e }),
                ),
            }
        }
    }

    fn record(&self, step: &Step, record: Record) {
        let windows: Vec<Value> = self
            .target
            .request("window.list", json!({}), COMMAND_WAIT)
            .ok()
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        for window in windows.iter().filter_map(|w| w["label"].as_str()) {
            let state = self
                .target
                .request("ui.state", json!({ "window": window }), COMMAND_WAIT);
            match record {
                Record::State => self.event(
                    "record.state",
                    json!({ "step": step.id, "window": window, "state": state.as_ref().map(loggable).unwrap_or(Value::Null), "error": state.as_ref().err().map(|e| e.to_string()) }),
                ),
                Record::Panes => {
                    let tabs = state
                        .ok()
                        .and_then(|s| s["tabs"].as_array().cloned())
                        .unwrap_or_default();
                    for tab in &tabs {
                        let panes = tab["panes"].as_array().map_or(0, Vec::len);
                        for pane in 0..panes {
                            let params = json!({ "window": window, "tab": tab["index"], "pane": pane });
                            let text = self.target.request("pane.text", params, COMMAND_WAIT);
                            self.event(
                                "record.pane",
                                json!({ "step": step.id, "window": window, "tab": tab["index"], "pane": pane,
                                        "text": text.as_ref().ok().map(text_of), "error": text.as_ref().err().map(|e| e.to_string()) }),
                            );
                        }
                    }
                }
            }
        }
        if record == Record::State {
            self.event(
                "record.windows",
                json!({ "step": step.id, "windows": windows }),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::checklist::CheckList;
    use std::path::PathBuf;

    /// Termpaper as a script: answers by method, and keeps what it was asked.
    #[derive(Default)]
    struct Fake {
        asked: Mutex<Vec<(String, Value)>>,
        restarts: Mutex<u32>,
        /// Set once window.new is asked.
        opened: Mutex<bool>,
        /// Termpaper has its main window alone, and none has opened in the run.
        alone: bool,
    }

    /// A 1 × 1 PNG.
    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    impl Target for Fake {
        fn request(&self, method: &str, params: Value, _: Duration) -> Result<Value, RpcError> {
            lock(&self.asked).push((method.to_string(), params.clone()));
            match method {
                "pane.text" => Ok(json!({ "text": "$ echo smoke-R1\nsmoke-R1" })),
                "pane.run" => Ok(json!({ "bytes": 3 })),
                "window.list" if self.alone => Ok(json!([{ "label": "main" }])),
                "window.list" => Ok(json!([{ "label": "main" }, { "label": "termpaper-2" }])),
                "window.capture" => Ok(json!({ "png": PNG, "width": 1, "height": 1 })),
                "ui.state" => Ok(json!({ "tabs": [{ "index": 0, "panes": [{}, {}] }] })),
                "window.new" => {
                    *lock(&self.opened) = true;
                    Ok(json!({ "shell": "bash" }))
                }
                _ => Err(RpcError::failed(format!("{method} failed"))),
            }
        }
        fn restart(&self, _update: bool) -> Result<Value, String> {
            *lock(&self.restarts) += 1;
            Ok(json!({ "pid": 2 }))
        }
        fn wait_ready(&self, label: &str, _: Duration) -> bool {
            label == "main"
        }
        fn newest_window(&self) -> Option<String> {
            if self.alone {
                return None;
            }
            Some(
                if *lock(&self.opened) {
                    "termpaper-3"
                } else {
                    "termpaper-2"
                }
                .into(),
            )
        }
    }

    fn scratch(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "termpaper-harness-runner-{name}-{}-{}",
            std::process::id(),
            crate::results::stamp(std::time::SystemTime::now())
        ))
    }

    fn step(json: Value) -> Step {
        let list = json!({ "name": "t", "title": "T", "steps": [json] }).to_string();
        CheckList::parse(&list).unwrap().steps.remove(0)
    }

    fn with_runner<T>(name: &str, f: impl FnOnce(&Runner, &Fake) -> T) -> (T, Vec<Value>) {
        with_fake(name, Fake::default(), f)
    }

    fn with_fake<T>(
        name: &str,
        fake: Fake,
        f: impl FnOnce(&Runner, &Fake) -> T,
    ) -> (T, Vec<Value>) {
        let dir = scratch(name);
        let results = Mutex::new(Results::create(&dir).unwrap());
        let platform = checklist::Platform {
            os: "windows".into(),
            wsl: false,
        };
        let runner = Runner {
            target: &fake,
            results: &results,
            platform: &platform,
            system_clipboard: false,
            vars: vec![("run", "R1".into())],
        };
        let out = f(&runner, &fake);
        drop(results);
        let log = std::fs::read_to_string(dir.join("log.jsonl"))
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        std::fs::remove_dir_all(&dir).unwrap();
        (out, log)
    }

    #[test]
    fn harness_files_makes_a_folder_of_the_profile_and_nothing_outside_it() {
        let profile = scratch("files");
        let source = profile.join("source.png");
        std::fs::create_dir_all(&profile).unwrap();
        std::fs::write(&source, b"png").unwrap();
        let made = files_in(
            &profile,
            &json!({ "dir": "walk", "copy": { "a 1.png": source.to_string_lossy() }, "write": { "b.html": "<p>b" } }),
        )
        .unwrap();
        assert_eq!(made["files"], json!(["a 1.png", "b.html"]));
        assert_eq!(
            std::fs::read(profile.join("walk").join("a 1.png")).unwrap(),
            b"png"
        );
        assert_eq!(
            std::fs::read_to_string(profile.join("walk").join("b.html")).unwrap(),
            "<p>b"
        );
        // Made again: emptied first.
        files_in(
            &profile,
            &json!({ "dir": "walk", "write": { "c.htm": "" } }),
        )
        .unwrap();
        assert!(!profile.join("walk").join("b.html").exists());
        for bad in [
            json!({ "dir": ".." }),
            json!({ "dir": "a/b" }),
            json!({ "dir": "walk", "write": { "../x.html": "" } }),
            json!({ "dir": "walk", "write": { "C:x.html": "" } }),
            json!({}),
        ] {
            assert!(files_in(&profile, &bad).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&profile).unwrap();
    }

    #[test]
    fn an_auto_step_runs_its_commands_checks_and_captures() {
        let s = step(json!({
            "id": "echo", "title": "Echo", "text": "x", "kind": "auto",
            "run": [
                { "method": "pane.run", "params": { "command": "echo smoke-{{run}}" } },
                { "method": "pane.text", "expect": "(?m)^smoke-{{run}}$" },
                { "method": "pane.text", "expect": "absent", "platforms": ["macos"] },
            ],
            "shots": { "windows": "all" },
        }));
        let ((outcome, asked), log) = with_runner("auto", |runner, fake| {
            (runner.run(&s), lock(&fake.asked).clone())
        });
        assert!(outcome.ok(), "{:?}", outcome.failures);
        assert_eq!(outcome.checks, (3, 3));
        assert_eq!(
            asked[0],
            (
                "pane.run".to_string(),
                json!({ "command": "echo smoke-R1" })
            )
        );
        // The macOS-only command is not run here; "all" is both windows.
        assert_eq!(asked.iter().filter(|(m, _)| m == "pane.text").count(), 1);
        assert_eq!(
            outcome.shots,
            ["shots/001-echo-main.png", "shots/002-echo-termpaper-2.png"]
        );
        let kinds: Vec<&str> = log.iter().map(|l| l["type"].as_str().unwrap()).collect();
        assert_eq!(
            kinds,
            ["step.run", "command", "command", "shot", "shot", "step.ran"]
        );
        assert_eq!(log[2]["expected"], json!(true));
        assert_eq!(log[3]["path"], "shots/001-echo-main.png");
    }

    #[test]
    fn windows_are_as_remembered_each_its_own() {
        let w = |label: &str, p: [f64; 4]| (label.to_string(), p);
        let a = [100.0, 90.0, 800.0, 500.0];
        let b = [380.0, 300.0, 760.0, 480.0];
        // The other window's label made anew: paired by place, the offsets given.
        let offsets = as_remembered(
            &[w("main", a), w("termpaper-1", b)],
            &[
                w("termpaper-set-9", [381.0, 300.0, 760.0, 480.0]),
                w("main", a),
            ],
            1.0,
        )
        .unwrap();
        assert_eq!(offsets[1]["now"], "termpaper-set-9");
        assert_eq!(offsets[1]["offset"], json!([1.0, 0.0, 0.0, 0.0]));
        // Two windows at one place: one of them is not where it was (the Linux test machine, hand checks 5 and 6).
        assert!(
            as_remembered(&[w("main", a), w("x", b)], &[w("main", b), w("y", b)], 24.0).is_err()
        );
        // Whichever window a restore put the main window's place in.
        assert!(as_remembered(&[w("main", a), w("x", b)], &[w("main", b), w("y", a)], 1.0).is_ok());
        // Over the tolerance, and a count that differs.
        assert!(as_remembered(
            &[w("main", a)],
            &[w("main", [103.0, 90.0, 800.0, 500.0])],
            1.0
        )
        .is_err());
        assert!(as_remembered(&[w("main", a), w("x", b)], &[w("main", a)], 24.0).is_err());
        let list = json!([{ "label": "main", "x": 1.0, "y": 2.0, "width": 3.0, "height": 4.0 }, { "x": null }]);
        assert_eq!(places(&list), vec![w("main", [1.0, 2.0, 3.0, 4.0])]);
    }

    #[test]
    fn a_step_whose_requirement_fails_is_not_here_not_failed() {
        let s = step(json!({
            "id": "z", "title": "Z", "text": "x", "kind": "auto",
            "run": [
                { "method": "pane.run", "params": { "command": "first" } },
                { "method": "app.which", "params": { "program": "zsh" }, "require": true },
                { "method": "pane.run", "params": { "command": "never" } },
            ],
        }));
        let ((outcome, asked), _) = with_runner("req", |runner, fake| {
            (runner.run(&s), lock(&fake.asked).len())
        });
        assert!(outcome.ok(), "{:?}", outcome.failures);
        assert_eq!(
            outcome.not_here.as_deref(),
            Some("app.which: app.which failed")
        );
        // The command before it counts; the requirement and what follows do not.
        assert_eq!(outcome.checks, (1, 1));
        assert_eq!(asked, 2);
    }

    #[test]
    fn a_required_step_that_would_be_not_here_fails_instead() {
        // As a check list could not say it (validate refuses `require` in a required step): built here.
        let mut s = step(json!({
            "id": "r", "title": "R", "text": "x", "kind": "auto",
            "run": [
                { "method": "app.which", "params": { "program": "zsh" }, "require": true },
            ],
        }));
        s.required = Some("the guarantee rests on it".into());
        let ((outcome, _), _) = with_runner("required", |runner, fake| {
            (runner.run(&s), lock(&fake.asked).len())
        });
        assert!(!outcome.ok());
        assert!(outcome.not_here.is_none());
        assert!(outcome.failures[0]
            .starts_with("a required step did not run (the guarantee rests on it)"));
    }

    #[test]
    fn a_failure_stops_the_step_unless_the_command_is_optional() {
        let s = step(json!({
            "id": "f", "title": "F", "text": "x", "kind": "auto",
            "run": [
                { "method": "tab.new", "optional": true },
                { "method": "pane.text", "expect": "nothing like it" },
                { "method": "pane.run", "params": { "command": "never" } },
            ],
        }));
        let ((outcome, asked), log) = with_runner("fail", |runner, fake| {
            (runner.run(&s), lock(&fake.asked).len())
        });
        assert!(!outcome.ok());
        assert_eq!(outcome.failures.len(), 2);
        assert!(outcome.failures[0].starts_with("tab.new: tab.new failed"));
        assert!(outcome.failures[1].contains("does not match"));
        assert_eq!(asked, 2);
        assert_eq!(outcome.checks, (1, 3));
        assert_eq!(log.last().unwrap()["ok"], json!(false));
    }

    #[test]
    fn a_failure_says_its_note_first() {
        let s = step(json!({
            "id": "n", "title": "N", "text": "x", "kind": "auto",
            "run": [
                { "method": "pane.text", "expect": "nothing like it", "note": "the permission is not given" },
                { "method": "harness.stopSound", "expect": "\"stopped\":false" },
            ],
        }));
        let (outcome, _) = with_runner("note", |runner, _| runner.run(&s));
        assert_eq!(outcome.failures.len(), 1);
        assert!(
            outcome.failures[0]
                .starts_with("the permission is not given (pane.text: the result does not match"),
            "{:?}",
            outcome.failures
        );
        let s = step(json!({
            "id": "q", "title": "Q", "text": "x", "kind": "auto",
            "run": [{ "method": "harness.stopSound", "expect": "\"stopped\":false" }],
        }));
        let (outcome, _) = with_runner("stop-sound", |runner, _| runner.run(&s));
        assert!(outcome.ok(), "{:?}", outcome.failures);
    }

    #[test]
    fn the_harness_does_its_own_methods() {
        let s = step(json!({
            "id": "restart", "title": "R", "text": "x", "kind": "auto",
            "run": [
                { "method": "harness.restart" },
                { "method": "harness.waitReady" },
                { "method": "harness.wait", "params": { "ms": 1 } },
                { "method": "harness.shot", "params": { "window": "{{newestWindow}}" } },
                { "method": "harness.waitReady", "params": { "window": "w9", "timeoutMs": 1 } },
            ],
        }));
        let ((outcome, restarts), _) = with_runner("own", |runner, fake| {
            (runner.run(&s), *lock(&fake.restarts))
        });
        assert_eq!(restarts, 1);
        assert_eq!(outcome.shots, ["shots/001-restart-termpaper-2.png"]);
        assert_eq!(
            outcome.failures,
            ["harness.waitReady: window w9's page was not ready in 1 ms"]
        );
    }

    #[test]
    fn a_new_window_is_one_newer_than_the_step() {
        let s = step(json!({
            "id": "w", "title": "W", "text": "x", "kind": "auto",
            "run": [
                { "method": "harness.waitReady", "params": { "newWindow": true, "timeoutMs": 50 } },
                { "method": "window.new" },
                { "method": "harness.waitReady", "params": { "newWindow": true, "timeoutMs": 2000 } },
                { "method": "window.close", "params": { "window": "{{newestWindow}}" }, "optional": true },
            ],
        }));
        let ((outcome, asked), log) = with_runner("new", |runner, fake| {
            (runner.run(&s), lock(&fake.asked).clone())
        });
        // The first wait, before any window opened, fails and stops the step.
        assert_eq!(
            outcome.failures,
            ["harness.waitReady: no new window's page was ready in 50 ms"]
        );
        assert!(asked.is_empty());
        let s = Step {
            run: s.run[1..].to_vec(),
            ..s
        };
        let ((outcome, asked), _) = with_runner("new2", |runner, fake| {
            (runner.run(&s), lock(&fake.asked).clone())
        });
        assert_eq!(outcome.failures, ["window.close: window.close failed"]);
        // The window.close is checked against the open windows first (not the last one).
        assert_eq!(asked[1].0, "window.list");
        assert_eq!(
            asked[2],
            (
                "window.close".to_string(),
                json!({ "window": "termpaper-3" })
            )
        );
        assert_eq!(log[1]["result"], Value::Null);
    }

    #[test]
    fn a_step_naming_the_newest_window_before_one_opened_fails_and_sends_nothing() {
        let s = step(json!({
            "id": "close-window", "title": "C", "text": "x", "kind": "auto",
            "run": [{ "method": "window.close", "params": { "window": "{{newestWindow}}" } }],
            "shots": { "windows": "{{newestWindow}}" },
        }));
        let alone = Fake {
            alone: true,
            ..Fake::default()
        };
        let ((outcome, asked), log) = with_fake("unfilled", alone, |runner, fake| {
            (runner.run(&s), lock(&fake.asked).clone())
        });
        assert_eq!(
            outcome.failures,
            ["window.close: no window has opened in this run ({{newestWindow}} has no value)"]
        );
        assert!(asked.is_empty(), "{asked:?}");
        assert!(log.iter().any(|l| l["type"] == "shot.failed"));
    }

    #[test]
    fn termpapers_last_window_is_closed_only_by_a_step_that_says_so() {
        let s = step(json!({
            "id": "close", "title": "C", "text": "x", "kind": "auto",
            "run": [
                { "method": "window.close", "params": { "window": "main" }, "optional": true },
                { "method": "window.close", "params": { "window": "main", "last": true } },
            ],
        }));
        let alone = Fake {
            alone: true,
            ..Fake::default()
        };
        let ((outcome, asked), _) = with_fake("last", alone, |runner, fake| {
            (runner.run(&s), lock(&fake.asked).clone())
        });
        assert!(
            outcome.failures[0].contains("is Termpaper's last window: not closed"),
            "{:?}",
            outcome.failures
        );
        let closes: Vec<_> = asked.iter().filter(|(m, _)| m == "window.close").collect();
        assert_eq!(closes.len(), 1);
        assert_eq!(closes[0].1["last"], json!(true));
    }

    #[test]
    fn a_step_records_its_windows_state_and_panes() {
        let s = step(json!({
            "id": "look", "title": "L", "text": "x", "kind": "manual", "record": ["panes", "state"],
        }));
        let (_, log) = with_runner("record", |runner, _| {
            let mut outcome = Outcome::default();
            runner.finish(&s, &mut outcome);
        });
        let kinds: Vec<&str> = log.iter().map(|l| l["type"].as_str().unwrap()).collect();
        assert_eq!(
            kinds,
            [
                "record.pane",
                "record.pane",
                "record.pane",
                "record.pane",
                "record.state",
                "record.state",
                "record.windows"
            ]
        );
        assert_eq!(log[0]["text"], "$ echo smoke-R1\nsmoke-R1");
    }

    #[test]
    fn an_expect_reads_the_text_of_a_result() {
        assert_eq!(text_of(&json!("a")), "a");
        assert_eq!(text_of(&json!({ "text": "t" })), "t");
        assert_eq!(text_of(&json!({ "match": "m", "groups": [] })), "m");
        assert_eq!(text_of(&json!({ "tabs": 2 })), r#"{"tabs":2}"#);
    }
}
