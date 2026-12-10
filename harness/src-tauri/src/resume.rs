//! A run taken up where it stopped. macOS's Screen Recording permission ends with "Quit & Reopen", which
//! quits the harness and opens it again with no arguments; a crash or a kill ends a run as abruptly. While a
//! check list's run goes, the harness keeps a record of it in its app-data folder
//! (`<app data>/runs-in-progress/<platform>-<check>-<stamp>.json`): the check list, the arguments as given
//! and the folder they were given in, the results folder, Termpaper's profile and the platform. The record
//! goes when the run is finished (Finish), or abandoned (the window closed, or Start over).
//!
//! The harness started with no check list while a record is there takes up the newest run; started with
//! the same check list and options, it takes up that one (`--no-resume` starts afresh). The run goes on in
//! its results folder (log.jsonl appended, `run.resume` in it), its profile emptied (the Termpaper log of
//! the part before kept as `termpaper-before-restart-<n>.log`): each manual step already answered keeps
//! its answer and is not asked again; every automatic step runs again, from a fresh Termpaper, to build the
//! state the later steps rest on, its new result replacing the old. The manual step
//! the run was cut short at is asked again, without its commands if they ran already: the Mac's screen
//! recording step forgets the permission in them, which the user has just given before Quit & Reopen.

use crate::results::{self, Answer, StepLine};
use crate::Args;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

/// The harness's identifier (tauri.conf.json): its app-data folder's name, as Tauri names it.
const IDENTIFIER: &str = "com.termpaper.harness";

/// The run in progress, as the harness keeps it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// The check list's name.
    pub name: String,
    /// The check list's file.
    pub check: PathBuf,
    /// The harness's arguments as given (the program's name left out).
    pub args: Vec<String>,
    /// The folder they were given in: relative paths in them are of it.
    pub cwd: PathBuf,
    /// The run's results folder (`<results>/<platform>/<check>/<stamp>`).
    pub results: PathBuf,
    /// Termpaper's profile, kept for the run's resume.
    pub profile: PathBuf,
    /// The platform's name in the results.
    pub platform: String,
    pub stamp: String,
    /// The harness's process that has the run.
    pub pid: u32,
}

/// The folder of the runs in progress: the harness's app-data folder's `runs-in-progress` (Tauri's
/// app_data_dir, found before Tauri is up). None where the home folder is not known.
pub fn state_dir() -> Option<PathBuf> {
    let data = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
    }?;
    Some(data.join(IDENTIFIER).join("runs-in-progress"))
}

fn file_of(dir: &Path, record: &Record) -> PathBuf {
    dir.join(format!(
        "{}-{}-{}.json",
        results::file_part(&record.platform),
        results::file_part(&record.name),
        results::file_part(&record.stamp)
    ))
}

/// Keeps `record` in `dir` (written whole, then moved into place); its file.
pub fn write(dir: &Path, record: &Record) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let file = file_of(dir, record);
    let part = file.with_extension("json.part");
    let text = serde_json::to_string_pretty(record).map_err(|e| e.to_string())?;
    std::fs::write(&part, text).map_err(|e| format!("{}: {e}", part.display()))?;
    std::fs::rename(&part, &file).map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(file)
}

/// The records in `dir`, oldest run first. One whose results folder has no log any more is dropped.
pub fn read_all(dir: &Path) -> Vec<Record> {
    let mut records: Vec<Record> = std::fs::read_dir(dir)
        .map(|d| {
            d.flatten()
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|x| x == "json"))
                .filter_map(|p| {
                    let record: Record =
                        serde_json::from_str(&std::fs::read_to_string(&p).ok()?).ok()?;
                    if record.results.join("log.jsonl").is_file() {
                        Some(record)
                    } else {
                        let _ = std::fs::remove_file(&p);
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    records.sort_by(|a, b| (&a.stamp, &a.name).cmp(&(&b.stamp, &b.name)));
    records
}

/// Drops `record` from `dir`, if the file there is still its run's (another run may have the name).
pub fn delete(dir: &Path, record: &Record) {
    let file = file_of(dir, record);
    let ours = std::fs::read_to_string(&file)
        .ok()
        .and_then(|t| serde_json::from_str::<Record>(&t).ok())
        .is_some_and(|r| r.results == record.results);
    if ours {
        let _ = std::fs::remove_file(file);
    }
}

/// `path` as an absolute one, relative to `cwd`, without `.` parts.
fn absolute_in(cwd: &Path, path: &Path) -> PathBuf {
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    joined
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect()
}

/// What makes two starts the same run: the check list, Termpaper, where the results go, the platform's
/// name and the options that choose the steps and who answers them.
#[derive(Clone, Debug, PartialEq)]
pub struct Key {
    check: PathBuf,
    termpaper: Option<PathBuf>,
    results: PathBuf,
    platform: String,
    profile: Option<PathBuf>,
    fake_user: Option<PathBuf>,
    release: bool,
    allow_focus: bool,
    auto_only: bool,
    manual: Option<Vec<String>>,
    all: bool,
}

/// The run `args` (given in `cwd`) would make, on the platform named `platform`.
pub fn key(args: &Args, cwd: &Path, platform: &str) -> Option<Key> {
    let abs = |p: &PathBuf| absolute_in(cwd, p);
    Some(Key {
        check: abs(args.check.as_ref()?),
        termpaper: args.termpaper.as_ref().map(abs),
        results: abs(&args.results),
        platform: platform.to_string(),
        profile: args.profile.as_ref().map(abs),
        fake_user: args.fake_user.as_ref().map(abs),
        release: args.release,
        allow_focus: args.allow_focus,
        auto_only: args.auto_only,
        manual: args.manual.clone(),
        all: args.all,
    })
}

/// A record's arguments, read as the harness reads its own.
pub fn args_of(record: &Record) -> Result<Args, String> {
    use clap::Parser;
    Args::try_parse_from(
        std::iter::once("termpaper-harness".to_string()).chain(record.args.clone()),
    )
    .map_err(|e| format!("the run in progress's arguments: {e}"))
}

/// The record of the run `key` makes, if one is in progress.
pub fn matching(records: &[Record], key: &Key) -> Option<Record> {
    records
        .iter()
        .rev()
        .find(|r| {
            args_of(r)
                .ok()
                .and_then(|a| self::key(&a, &r.cwd, &r.platform))
                .as_ref()
                == Some(key)
        })
        .cloned()
}

/// Whether process `pid` is running.
pub fn alive(pid: u32) -> bool {
    if pid == std::process::id() {
        return true;
    }
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
        use windows::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
            PROCESS_SYNCHRONIZE,
        };
        unsafe {
            match OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            ) {
                Ok(handle) => {
                    let running = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
                    let _ = CloseHandle(handle);
                    running
                }
                Err(_) => false,
            }
        }
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(pid as libc::pid_t, 0) == 0
    }
}

/// Waits up to `timeout` for the harness that had the run to be gone (macOS reopens the harness as the old
/// one quits); whether it is.
pub fn wait_gone(pid: u32, timeout: Duration) -> bool {
    let end = Instant::now() + timeout;
    while alive(pid) {
        if Instant::now() > end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    true
}

/// The step the run waits on: the last whose commands ran with no answer to it after (none: the run is
/// between steps, or not yet in one).
pub fn waiting_step(log: &str) -> Option<String> {
    let mut waiting = None;
    for line in log
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
    {
        let step = line["step"].as_str();
        match line["type"].as_str() {
            Some("step.run") => waiting = step.map(str::to_string),
            Some("answer") if step.is_some() && waiting.as_deref() == step => waiting = None,
            _ => {}
        }
    }
    waiting
}

/// Whether step `step` is the Mac's screen recording permission step: one of its commands forgets the
/// permission first (`resetPermission`), so the permission is given while the run waits on it, and macOS
/// then offers Quit & Reopen.
pub fn asks_permission(step: &crate::checklist::Step) -> bool {
    step.run
        .iter()
        .any(|c| !c.params["resetPermission"].is_null())
}

/// The app bundle the harness runs from (`<bundle>.app/Contents/MacOS/<program>`); none outside one.
pub fn app_bundle(exe: &Path) -> Option<PathBuf> {
    let bundle = exe.parent()?.parent()?.parent()?;
    let macos = exe.parent()?.file_name()? == "MacOS";
    let contents = exe.parent()?.parent()?.file_name()? == "Contents";
    (macos && contents && bundle.extension().is_some_and(|e| e == "app"))
        .then(|| bundle.to_path_buf())
}

/// How long the reopener leaves macOS to open the harness again itself, once the old one is gone.
pub const REOPEN_GRACE_S: u32 = 5;

/// The shell script that opens the harness again after Quit & Reopen, as macOS does not always (on macOS
/// 26 a harness started by `open` from ssh was quit and never opened again): it waits for process `$1` to
/// be gone, leaves macOS `REOPEN_GRACE_S` seconds, and opens bundle `$2` with no arguments, which takes the
/// run up, unless a harness is running by then (macOS opened it, or the owner did).
pub fn reopen_script() -> String {
    format!(
        "while kill -0 \"$1\" 2>/dev/null; do sleep 0.5; done; sleep {REOPEN_GRACE_S}; \
         pgrep -qx termpaper-harness || exec open \"$2\""
    )
}

/// A resumed run's Termpaper starts from an empty profile: every automatic step runs again from the start,
/// and what the run's first part saved in the profile (a page's quality for its address, the plant's growth
/// rate, ...) is not what those steps expect to find. Only the harness's own profile (a folder of `temp`
/// named `termpaper-harness-*`) is emptied; whether it was.
pub fn empty_profile(profile: &Path, temp: &Path) -> Result<bool, String> {
    let ours = profile.is_absolute()
        && profile.parent() == Some(temp)
        && profile
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("termpaper-harness-"));
    if !ours || !profile.is_dir() {
        return Ok(false);
    }
    std::fs::remove_dir_all(profile).map_err(|e| format!("{}: {e}", profile.display()))?;
    std::fs::create_dir(profile).map_err(|e| format!("{}: {e}", profile.display()))?;
    Ok(true)
}

/// What a resumed run calls the Termpaper log of its part before restart `n` (1: the first restart), so the
/// log of the part after it does not replace it.
pub fn log_before_restart(n: usize) -> String {
    format!("termpaper-before-restart-{n}.log")
}

/// What the run's log says of it before the restart.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Earlier {
    /// Each step's last answer, by id.
    pub answers: BTreeMap<String, Answer>,
    /// Each step's captures, by id.
    pub shots: BTreeMap<String, Vec<String>>,
    /// The steps whose commands ran.
    pub ran: BTreeSet<String>,
    /// How many times the run was taken up already.
    pub restarts: usize,
}

/// A run's log.jsonl, read for its resume.
pub fn read_log(text: &str) -> Earlier {
    let mut earlier = Earlier::default();
    for line in text
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
    {
        let step = line["step"].as_str().map(str::to_string);
        match (line["type"].as_str(), step) {
            (Some("answer"), Some(step)) => {
                if let Ok(answer) = serde_json::from_value::<Answer>(line["answer"].clone()) {
                    earlier.answers.insert(step, answer);
                }
            }
            (Some("shot"), Some(step)) => {
                if let Some(path) = line["path"].as_str() {
                    earlier.shots.entry(step).or_default().push(path.into());
                }
            }
            (Some("step.ran"), Some(step)) => {
                earlier.ran.insert(step);
            }
            (Some("run.resume"), _) => earlier.restarts += 1,
            _ => {}
        }
    }
    earlier
}

/// Whether the run asks step `line` (on this platform, and not left out by --auto-only, --manual or the
/// regression schedule).
fn asked(line: &StepLine) -> bool {
    !line.skipped_here
        && !line.release_only
        && !line.focus_only
        && !line.not_run
        && !line.not_rechecked
        && !line.not_due
}

/// What a resumed run keeps.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Kept {
    /// Each step's kept answer (a manual step's, answered before the restart), in the list's order.
    pub answers: Vec<Option<Answer>>,
    /// Where the run goes on: the first step it asks that had no answer (none: every one had one).
    pub from: Option<usize>,
    /// That step is a manual one whose commands ran before the restart: it is asked without them.
    pub asked: bool,
    /// How many times the run was taken up before this one.
    pub restarts: usize,
}

impl Kept {
    /// The ids of the steps whose answers are kept.
    pub fn ids<'a>(&self, lines: &'a [StepLine]) -> Vec<&'a str> {
        lines
            .iter()
            .zip(&self.answers)
            .filter(|(_, a)| a.is_some())
            .map(|(l, _)| l.id.as_str())
            .collect()
    }
}

/// The resume of a run whose log said `earlier`: each manual step it asks that was answered keeps its
/// answer and captures (in `lines`, for the summary); an automatic step's answer is not kept, as it runs
/// again.
pub fn keep(lines: &mut [StepLine], earlier: &Earlier) -> Kept {
    let mut kept = Kept {
        answers: vec![None; lines.len()],
        from: None,
        asked: false,
        restarts: earlier.restarts,
    };
    for (i, line) in lines.iter_mut().enumerate() {
        if !asked(line) {
            continue;
        }
        let answer = earlier.answers.get(&line.id);
        if answer.is_none() && kept.from.is_none() {
            kept.from = Some(i);
            kept.asked = line.kind == "manual" && earlier.ran.contains(&line.id);
        }
        if line.kind == "manual" {
            if let Some(answer) = answer {
                line.answer = Some(answer.clone());
                line.shots = earlier.shots.get(&line.id).cloned().unwrap_or_default();
                kept.answers[i] = Some(answer.clone());
            }
        }
    }
    kept
}

/// The summary header's line for a resumed run.
pub fn header(kept: &Kept, lines: &[StepLine]) -> String {
    let times = kept.restarts + 1;
    let ids = kept.ids(lines);
    let answers = match ids.len() {
        0 => "no answer kept".to_string(),
        1 => format!("1 answer kept ({})", ids[0]),
        n => format!("{n} answers kept ({})", ids.join(", ")),
    };
    let from = match kept.from {
        Some(i) => format!("on from step {} ({})", i + 1, lines[i].id),
        None => "every step was answered".into(),
    };
    format!(
        "after a restart{}: {answers}; the automatic steps ran again; {from}",
        if times > 1 {
            format!(" ({times} times)")
        } else {
            String::new()
        }
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "termpaper-harness-test-resume-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn record(results: &Path, stamp: &str) -> Record {
        Record {
            name: "smoke".into(),
            check: PathBuf::from("/repo/harness/checks/smoke.json"),
            args: [
                "--check",
                "harness/checks/smoke.json",
                "--termpaper",
                "tp.exe",
            ]
            .map(String::from)
            .to_vec(),
            cwd: PathBuf::from("/repo"),
            results: results.to_path_buf(),
            profile: PathBuf::from("/tmp/termpaper-harness-smoke"),
            platform: "macos".into(),
            stamp: stamp.into(),
            pid: 4242,
        }
    }

    #[test]
    fn a_record_is_written_read_and_deleted() {
        let dir = scratch("record");
        let state = dir.join("state");
        assert!(read_all(&state).is_empty());
        let run = dir.join("results/macos/smoke/20261205-100000Z");
        std::fs::create_dir_all(&run).unwrap();
        std::fs::write(run.join("log.jsonl"), "").unwrap();
        let first = record(&run, "20261205-100000Z");
        let file = write(&state, &first).unwrap();
        assert_eq!(
            file.file_name().unwrap(),
            "macos-smoke-20261205-100000Z.json"
        );
        assert_eq!(read_all(&state), std::slice::from_ref(&first));
        // A newer run is listed after it; one whose results are gone is dropped.
        let later_run = dir.join("results/macos/smoke/20261205-110000Z");
        std::fs::create_dir_all(&later_run).unwrap();
        std::fs::write(later_run.join("log.jsonl"), "").unwrap();
        let later = record(&later_run, "20261205-110000Z");
        write(&state, &later).unwrap();
        let gone = record(&dir.join("nowhere"), "20261205-120000Z");
        let gone_file = write(&state, &gone).unwrap();
        assert_eq!(read_all(&state), [first.clone(), later.clone()]);
        assert!(!gone_file.exists());
        // Deleted only when the file is still that run's.
        let mut other = first.clone();
        other.results = dir.join("elsewhere");
        delete(&state, &other);
        assert_eq!(read_all(&state).len(), 2);
        delete(&state, &first);
        assert_eq!(read_all(&state), std::slice::from_ref(&later));
        delete(&state, &later);
        assert!(read_all(&state).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_same_arguments_from_another_folder_are_the_same_run() {
        let dir = scratch("key");
        let r = record(&dir, "20261205-100000Z");
        let args = args_of(&r).unwrap();
        let k = key(&args, &r.cwd, "macos").unwrap();
        assert_eq!(matching(std::slice::from_ref(&r), &k), Some(r.clone()));
        // The same files, given absolute from another folder.
        let again = Args::try_parse_from_absolute(&[
            "--check",
            "/repo/harness/checks/./smoke.json",
            "--termpaper",
            "/repo/tp.exe",
            "--results",
            "/repo/harness-results",
        ]);
        assert_eq!(
            key(&again, Path::new("/elsewhere"), "macos"),
            Some(k.clone())
        );
        // Another check list, platform or selection is another run.
        for other in [
            vec![
                "--check",
                "/repo/harness/checks/keys.json",
                "--termpaper",
                "/repo/tp.exe",
            ],
            vec![
                "--check",
                "/repo/harness/checks/smoke.json",
                "--termpaper",
                "/repo/tp.exe",
                "--auto-only",
            ],
            vec![
                "--check",
                "/repo/harness/checks/smoke.json",
                "--termpaper",
                "/repo/tp.exe",
                "--manual",
                "look",
            ],
        ] {
            let a = Args::try_parse_from_absolute(&other);
            assert_eq!(
                matching(
                    std::slice::from_ref(&r),
                    &key(&a, Path::new("/x"), "macos").unwrap()
                ),
                None
            );
        }
        assert_eq!(
            matching(&[r], &key(&args, Path::new("/repo"), "wsl").unwrap()),
            None
        );
        // No check list: no run to match.
        let none = Args::try_parse_from_absolute(&[]);
        assert_eq!(key(&none, Path::new("/repo"), "macos"), None);
    }

    impl Args {
        fn try_parse_from_absolute(more: &[&str]) -> Args {
            use clap::Parser;
            Args::try_parse_from(std::iter::once("termpaper-harness").chain(more.iter().copied()))
                .unwrap()
        }
    }

    fn line(id: &str, kind: &str) -> StepLine {
        StepLine {
            id: id.into(),
            title: id.into(),
            kind: kind.into(),
            ..StepLine::default()
        }
    }

    fn answer_line(step: &str, verdict: &str, note: Option<&str>) -> String {
        let mut answer = json!({ "verdict": verdict });
        if let Some(n) = note {
            answer["note"] = json!(n);
        }
        json!({ "t": "2026-12-05T10:00:00.000Z", "type": "answer", "step": step, "answer": answer })
            .to_string()
    }

    /// A run cut short at its manual `permission` step: two automatic steps, one manual step answered
    /// (fail, with a note and a capture), the permission step not answered, and steps after it.
    fn interrupted_log() -> String {
        [
            json!({ "type": "run.start", "check": "c", "steps": [] }).to_string(),
            answer_line("setup", "pass", None),
            json!({ "type": "shot", "step": "look", "path": "shots/001-look-main.png" })
                .to_string(),
            answer_line("look", "fail", Some("the frame is gray")),
            answer_line("tweak", "fail", Some("1 of 3 checks failed")),
            json!({ "type": "step.run", "step": "permission" }).to_string(),
            json!({ "type": "step.ran", "step": "permission", "ok": true }).to_string(),
            json!({ "type": "termpaper.log", "line": "x" }).to_string(),
            "not json".to_string(),
        ]
        .join("\n")
    }

    fn lines() -> Vec<StepLine> {
        let mut not_due = line("old", "manual");
        not_due.not_due = true;
        let mut elsewhere = line("linux-only", "auto");
        elsewhere.skipped_here = true;
        vec![
            line("setup", "auto"),
            line("look", "manual"),
            not_due,
            elsewhere,
            line("tweak", "auto"),
            line("permission", "manual"),
            line("after", "auto"),
            line("last", "manual"),
        ]
    }

    #[test]
    fn the_run_goes_on_at_its_first_unanswered_step_with_its_answers_kept() {
        let earlier = read_log(&interrupted_log());
        assert_eq!(earlier.answers.len(), 3);
        assert_eq!(earlier.restarts, 0);
        let mut lines = lines();
        let kept = keep(&mut lines, &earlier);
        // The permission step (6th) is where it goes on, asked without its commands, which ran.
        assert_eq!(kept.from, Some(5));
        assert!(kept.asked);
        // The manual answer is kept, with its note and capture; the automatic ones are not (they run again).
        assert_eq!(kept.ids(&lines), ["look"]);
        let look = lines[1].answer.as_ref().unwrap();
        assert_eq!(
            (look.verdict.as_str(), look.note.as_deref()),
            ("fail", Some("the frame is gray"))
        );
        assert_eq!(lines[1].shots, ["shots/001-look-main.png"]);
        assert!(lines[0].answer.is_none() && lines[4].answer.is_none());
        assert!(kept.answers[0].is_none() && kept.answers[4].is_none());
        // Steps the run does not ask are left as they were.
        assert!(lines[2].answer.is_none() && lines[3].answer.is_none());
    }

    #[test]
    fn a_later_answer_replaces_an_automatic_result_and_never_a_kept_one() {
        // The resumed run's log: the first part, run.resume, the automatic steps again, then the rest.
        let log = [
            interrupted_log(),
            json!({ "type": "run.resume" }).to_string(),
            answer_line("setup", "pass", None),
            answer_line("tweak", "pass", None),
            answer_line("permission", "pass", None),
        ]
        .join("\n");
        let earlier = read_log(&log);
        assert_eq!(earlier.restarts, 1);
        assert_eq!(earlier.answers["tweak"].verdict, "pass");
        // The regression schedule reads the run's last answer of each step: the new automatic one.
        let run = crate::regression::parse_log("macos", "c", "20261205-100000Z", &log).unwrap();
        assert_eq!(run.verdicts.get("tweak"), Some(&true));
        assert_eq!(run.verdicts.get("look"), Some(&false));
        // Taken up a second time: the answers of both parts are kept.
        let mut lines = lines();
        let kept = keep(&mut lines, &earlier);
        assert_eq!(kept.ids(&lines), ["look", "permission"]);
        assert_eq!(kept.from, Some(6));
        // An automatic step goes on as any other.
        assert!(!kept.asked);
        assert_eq!(kept.restarts, 1);
    }

    #[test]
    fn a_resumed_run_has_one_summary_of_the_whole_run() {
        let mut lines = lines();
        let kept = keep(&mut lines, &read_log(&interrupted_log()));
        // After the restart: the automatic steps ran again (passing now) and the rest was answered.
        for (i, l) in lines.iter_mut().enumerate() {
            if l.kind == "auto" && !l.skipped_here {
                l.checks = Some((3, 3));
                l.answer = Some(Answer {
                    verdict: "pass".into(),
                    choice: None,
                    text: None,
                    note: None,
                });
            } else if l.kind == "manual" && !l.not_due && kept.answers[i].is_none() {
                l.answer = Some(Answer {
                    verdict: "pass".into(),
                    choice: None,
                    text: None,
                    note: None,
                });
            }
        }
        let text = results::summary(
            "Check: macos",
            &[("Resumed", header(&kept, &lines))],
            &lines,
        );
        assert!(
            text.contains(
                "- **Resumed:** after a restart: 1 answer kept (look); the automatic steps ran again; on from step 6 (permission)"
            ),
            "{text}"
        );
        assert!(
            text.contains("5 passed, 1 failed, 0 skipped, 0 not answered, of 6"),
            "{text}"
        );
        assert!(
            text.contains(
                "(look) | manual | fail | - |  | the frame is gray | shots/001-look-main.png |"
            ),
            "{text}"
        );
        assert!(text.contains("(tweak) | auto | pass | 3/3 |"), "{text}");
        let again = Kept {
            restarts: 1,
            from: None,
            ..kept.clone()
        };
        assert!(header(&again, &lines).starts_with("after a restart (2 times): 1 answer kept"));
        assert!(header(&again, &lines).ends_with("every step was answered"));
    }

    #[test]
    fn the_run_waits_on_the_step_whose_commands_ran_with_no_answer_after() {
        assert_eq!(
            waiting_step(&interrupted_log()).as_deref(),
            Some("permission")
        );
        let answered = format!(
            "{}
{}",
            interrupted_log(),
            answer_line("permission", "pass", None)
        );
        assert_eq!(waiting_step(&answered), None);
        // An answer to another step (a kept one, written on resume) does not end the wait.
        let other = format!(
            "{}
{}",
            interrupted_log(),
            answer_line("look", "pass", None)
        );
        assert_eq!(waiting_step(&other).as_deref(), Some("permission"));
        assert_eq!(waiting_step(""), None);
    }

    #[test]
    fn the_permission_step_is_the_one_that_forgets_the_permission() {
        let check = crate::checklist::CheckList::parse(
            &json!({ "name": "c", "title": "c", "steps": [
                { "id": "permission", "title": "p", "text": "t", "kind": "manual", "run": [
                    { "method": "settings.set", "params": { "key": "backgroundSound", "value": false } },
                    { "method": "background.sound", "params": { "synthetic": false, "resetPermission": "com.termpaper.harness" } }
                ] },
                { "id": "sound", "title": "s", "text": "t", "kind": "manual", "run": [
                    { "method": "background.sound", "params": { "synthetic": false } }
                ] }
            ] })
            .to_string(),
        )
        .unwrap();
        assert!(asks_permission(&check.steps[0]));
        assert!(!asks_permission(&check.steps[1]));
    }

    #[test]
    fn the_harness_reopens_from_its_app_bundle_only() {
        let exe = Path::new("/Users/me/h/Termpaper Harness.app/Contents/MacOS/termpaper-harness");
        assert_eq!(
            app_bundle(exe),
            Some(PathBuf::from("/Users/me/h/Termpaper Harness.app"))
        );
        assert_eq!(
            app_bundle(Path::new("/Users/me/h/release/termpaper-harness")),
            None
        );
        assert_eq!(app_bundle(Path::new("/a/b.app/Contents/Resources/x")), None);
        let script = reopen_script();
        assert!(script.contains("kill -0 \"$1\""), "{script}");
        assert!(
            script.contains("pgrep -qx termpaper-harness || exec open \"$2\""),
            "{script}"
        );
    }

    #[test]
    fn a_resumed_run_empties_only_the_harness_own_profile() {
        let temp = scratch("profiles");
        let ours = temp.join("termpaper-harness-gpu-backgrounds-mac-20261206-032250Z");
        std::fs::create_dir_all(ours.join("pages")).unwrap();
        std::fs::write(ours.join("settings.json"), "{\"quality\":1}").unwrap();
        assert_eq!(empty_profile(&ours, &temp), Ok(true));
        assert!(ours.is_dir());
        assert_eq!(std::fs::read_dir(&ours).unwrap().count(), 0);

        let given = temp.join("my-profile");
        std::fs::create_dir_all(&given).unwrap();
        std::fs::write(given.join("settings.json"), "{}").unwrap();
        assert_eq!(empty_profile(&given, &temp), Ok(false));
        assert!(given.join("settings.json").exists());
        let elsewhere = temp.join("x").join("termpaper-harness-a");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("f"), "").unwrap();
        assert_eq!(empty_profile(&elsewhere, &temp), Ok(false));
        assert!(elsewhere.join("f").exists());
        assert_eq!(
            empty_profile(&temp.join("termpaper-harness-gone"), &temp),
            Ok(false)
        );
        assert_eq!(log_before_restart(2), "termpaper-before-restart-2.log");
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn this_process_is_alive() {
        assert!(alive(std::process::id()));
        assert!(wait_gone(u32::MAX - 1, Duration::from_millis(10)) || alive(u32::MAX - 1));
    }
}
