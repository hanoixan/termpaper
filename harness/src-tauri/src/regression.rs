//! The regression schedule (README.md "Dev harness"): which of a check list's steps a run takes, from the
//! runs before it. A step that has passed again and again, over several commits and with no failure of
//! late, is stable: it runs on a schedule (every seven days per platform, and in every `--release` run)
//! instead of every run. It is active again, every run, as soon as what it covers may have changed: a
//! path its check watches (`watches`) changed since the commit of its last pass, a shared path its check
//! depends on (`dependsOn`, and the harness's own side always) changed, its check-list entry changed, or it
//! failed on any platform since that pass. A new step is active until it is stable; a start-up step, or one
//! marked `"always": true`, always runs.
//!
//! The history is every run's results folder (`<results>/<platform>/<check>/<stamp>/log.jsonl`) in this
//! checkout's harness-results, the main checkout's and its worktrees' (`.worktrees/*/harness-results`), and
//! any given with `--history`; perfbox's and the Mac's arrive through `remote.ps1 -Action collect`. A run's
//! commit is in its log (`run.start`'s `commit`); for a run from before the harness recorded it, the commit
//! its checkout's HEAD was at, from git's reflog (a remote clone's comes with collect, in
//! `<results>/<platform>/reflogs/<clone>.txt`). What was read is kept in `<results>/regression-index.json`.

use crate::checklist::{CheckList, Kind, Platform, Step};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

/// When a step is stable, and how often a stable one runs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rules {
    /// Passes in a row, on one platform, before a step is stable.
    pub runs: usize,
    /// The distinct commits those passes were made on, at least.
    pub commits: usize,
    /// Days without a failure on the platform before a step is stable.
    pub quiet_days: i64,
    /// A stable step runs at least this often, in days, on each platform.
    pub due_days: i64,
}

/// An automatic step's rules.
pub const AUTO: Rules = Rules {
    runs: 5,
    commits: 3,
    quiet_days: 14,
    due_days: 7,
};

/// A manual step's rules: fewer passes, as a person answers one far less often than an automatic step
/// runs (in the history to 2026-11-28, a median of once per platform, against six).
pub const MANUAL: Rules = Rules {
    runs: 2,
    commits: 2,
    quiet_days: 14,
    due_days: 7,
};

impl Rules {
    /// A kind of step's rules: AUTO or MANUAL, or for trying others, TERMPAPER_REGRESSION_AUTO or
    /// TERMPAPER_REGRESSION_MANUAL as `runs,commits,quiet days,due days`.
    pub fn of(kind: Kind) -> Rules {
        let (rules, var) = match kind {
            Kind::Auto => (AUTO, "TERMPAPER_REGRESSION_AUTO"),
            Kind::Manual => (MANUAL, "TERMPAPER_REGRESSION_MANUAL"),
        };
        std::env::var(var)
            .ok()
            .and_then(|v| {
                let n: Vec<i64> = v.split(',').filter_map(|x| x.trim().parse().ok()).collect();
                match n[..] {
                    [runs, commits, quiet_days, due_days] if runs > 0 && due_days > 0 => {
                        Some(Rules {
                            runs: runs as usize,
                            commits: commits.max(0) as usize,
                            quiet_days,
                            due_days,
                        })
                    }
                    _ => None,
                }
            })
            .unwrap_or(rules)
    }

    fn text(&self) -> String {
        format!(
            "stable after {} passes in a row on a platform, over {} distinct commits, with no failure there in {} days; then run every {} days per platform",
            self.runs, self.commits, self.quiet_days, self.due_days
        )
    }
}

const DAY: i64 = 86_400;

/// A shared path group a check may depend on (its `dependsOn`), by name.
pub struct Shared {
    pub name: &'static str,
    /// A broad group (the app's core, the harness): a change to it makes the automatic steps of the checks
    /// that depend on it active, not their manual ones. Its paths change most days, and a hand step asked
    /// again for every one of them would never be stable; a manual step is active again for its own
    /// `watches` and the narrow groups.
    pub broad: bool,
    pub globs: &'static [&'static str],
}

/// The shared groups. `harness` (the harness's side in Termpaper and what runs the steps) is every check's.
pub const SHARED: &[Shared] = &[
    Shared {
        name: "harness",
        broad: true,
        globs: &[
            "harness/src-tauri/src/runner.rs",
            "harness/src-tauri/src/server.rs",
            "harness/src-tauri/src/termpaper.rs",
            "harness/src-tauri/src/clipboard.rs",
            "harness/protocol/**",
            "src/dev-harness/**",
            "src-tauri/src/dev_harness.rs",
            "src-tauri/src/dev_harness/**",
        ],
    },
    Shared {
        name: "xterm",
        broad: false,
        globs: &["vendor/xterm/**"],
    },
    Shared {
        name: "backgrounds-kit",
        broad: false,
        globs: &["scripts/backgrounds/kit.js"],
    },
    Shared {
        name: "keys",
        broad: false,
        globs: &["src/keys/**"],
    },
    Shared {
        name: "settings",
        broad: false,
        globs: &["src/settings*.ts"],
    },
    Shared {
        name: "app-shell",
        broad: true,
        globs: &[
            "index.html",
            "src/main.ts",
            "src/tab-manager.ts",
            "src/window-session.ts",
            "src/launch-popup.ts",
            "src/shell-picker.ts",
            "src/window-options.ts",
            "src/chrome.ts",
            "src/frame.ts",
            "src/icons.ts",
            "src/app-actions.ts",
            "src/styles/index.css",
            "src/styles/base.css",
            "src/styles/tokens.css",
        ],
    },
    Shared {
        name: "pane-core",
        broad: true,
        globs: &[
            "src/split-view.ts",
            "src/terminal.ts",
            "src/pane-wiring.ts",
            "src/pane-services.ts",
            "src/pane-renderer.ts",
            "src/pane-resize.ts",
            "src/pane-header.ts",
            "src/layout.ts",
            "src/session.ts",
            "src/cell-metrics.ts",
            "src/output-flow.ts",
            "src/process-exit.ts",
            "src/failed-pane.ts",
            "src/renderer-health.ts",
            "src/frame-trace.ts",
            "src/scroll-bar.ts",
            "src/startup-input.ts",
            "src/plain-text.ts",
            "src/set-text.ts",
            "src/text-centre.ts",
            "src/bounds.ts",
            "src/titles.ts",
            "src/cwd.ts",
            "src/invoke.ts",
            "src/log.ts",
            "src/generated/contract.ts",
        ],
    },
    Shared {
        name: "rust-core",
        broad: true,
        globs: &[
            "src-tauri/src/lib.rs",
            "src-tauri/src/main.rs",
            "src-tauri/src/pty.rs",
            "src-tauri/src/session.rs",
            "src-tauri/src/input.rs",
            "src-tauri/src/flow.rs",
            "src-tauri/src/stall.rs",
            "src-tauri/src/echo_strip.rs",
            "src-tauri/src/shell.rs",
            "src-tauri/src/config.rs",
            "src-tauri/src/applog.rs",
            "src-tauri/src/frontend_log.rs",
            "src-tauri/src/conpty_hello.rs",
            "src-tauri/src/conpty_host.rs",
            "src-tauri/src/channel_post.rs",
            "src-tauri/src/engine.rs",
            "src-tauri/src/backend.rs",
            "src-tauri/src/sessionbus.rs",
            "src-tauri/src/window_files.rs",
            "src-tauri/src/spawn/termenv.rs",
            "src-tauri/src/spawn/instance.rs",
            "src-tauri/contract.json",
            "src-tauri/build.rs",
            "src-tauri/Cargo.toml",
            "src-tauri/tauri*.conf.json",
            "src-tauri/capabilities/**",
            "src-tauri/conpty/**",
        ],
    },
    Shared {
        name: "webview",
        broad: false,
        globs: &["vendor/tao/**", "vendor/wry/**"],
    },
    Shared {
        name: "pages",
        broad: false,
        globs: &[
            "src/protocol/**",
            "src/canvas/*.ts",
            "src/segment-manager.ts",
            "src/freeze/**",
            "src/collapse.ts",
            "src/consent-prompt.ts",
            "src/frame-focus.ts",
            "src/trusted.ts",
            "src/wheel-gesture.ts",
            "src/audio/pages.ts",
            "src/audio/policy.ts",
            "src/audio/speaker.ts",
            "src-tauri/src/capture.rs",
            "clients/python/src/termpaper/**",
        ],
    },
    Shared {
        name: "background-core",
        broad: false,
        globs: &[
            "src/background-page.ts",
            "src/background-options.ts",
            "src/pane-backdrop.ts",
            "src/screen-space.ts",
            "src/slider.ts",
            "src-tauri/src/background_page.rs",
            "src-tauri/src/screen_space.rs",
            "src-tauri/src/image.rs",
        ],
    },
];

/// What a check watches when it names nothing: Termpaper's code, all of it.
const WATCH_ALL: &[&str] = &["src/**", "src-tauri/**", "vendor/**"];

/// Whether `path` (forward slashes) matches `pattern`: `*` and `?` within one segment, `**` any segments.
pub fn glob_match(pattern: &str, path: &str) -> bool {
    fn segment(p: &[u8], s: &[u8]) -> bool {
        match p.first() {
            None => s.is_empty(),
            Some(b'*') => (0..=s.len()).any(|k| segment(&p[1..], &s[k..])),
            Some(b'?') => !s.is_empty() && segment(&p[1..], &s[1..]),
            Some(c) => s.first() == Some(c) && segment(&p[1..], &s[1..]),
        }
    }
    fn segments(p: &[&str], s: &[&str]) -> bool {
        match p.first() {
            None => s.is_empty(),
            Some(&"**") => (0..=s.len()).any(|k| segments(&p[1..], &s[k..])),
            Some(first) => {
                !s.is_empty()
                    && segment(first.as_bytes(), s[0].as_bytes())
                    && segments(&p[1..], &s[1..])
            }
        }
    }
    let p: Vec<&str> = pattern.split('/').collect();
    let s: Vec<&str> = path.split('/').collect();
    segments(&p, &s)
}

/// The paths of `changed` that one of `globs` matches.
pub fn matching(globs: &[String], changed: &[String]) -> Vec<String> {
    changed
        .iter()
        .filter(|path| globs.iter().any(|g| glob_match(g, path)))
        .cloned()
        .collect()
}

/// A time (Unix seconds) as its UTC date, `YYYY-MM-DD`.
pub fn date(time: i64) -> String {
    let days = time.div_euclid(DAY);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// A run folder's stamp (`YYYYMMDD-HHMMSSZ`) as Unix seconds.
pub fn stamp_time(stamp: &str) -> Option<i64> {
    let b = stamp.as_bytes();
    if b.len() != 16 || b[8] != b'-' || b[15] != b'Z' {
        return None;
    }
    let n = |r: std::ops::Range<usize>| stamp.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(4..6)?, n(6..8)?);
    let (hh, mm, ss) = (n(9..11)?, n(11..13)?, n(13..15)?);
    // Howard Hinnant's days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * DAY + hh * 3600 + mm * 60 + ss)
}

/// One run of a check list, as the schedule reads it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub platform: String,
    pub check: String,
    pub stamp: String,
    pub time: i64,
    /// The check list's path as the run had it (its checkout's, on its machine).
    pub check_file: String,
    /// The commit the run was made on, from its log (or the reflog: `Commits`).
    pub commit: Option<String>,
    /// Each step's verdict, by id: passed or failed. A step skipped, not answered or not run is not here,
    /// and neither is a manual step a scripted user (--fake-user) answered.
    pub verdicts: BTreeMap<String, bool>,
}

/// A run from its log.jsonl: its run.start and its answers (the last for each step).
pub fn parse_log(platform: &str, check: &str, stamp: &str, text: &str) -> Option<Run> {
    let mut lines = text
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok());
    let start = lines.find(|l| l["type"] == "run.start")?;
    let scripted = !start["fakeUser"].is_null();
    let manual: BTreeSet<&str> = start["steps"]
        .as_array()
        .map(|steps| {
            steps
                .iter()
                .filter(|s| s["kind"] == "manual")
                .filter_map(|s| s["id"].as_str())
                .collect()
        })
        .unwrap_or_default();
    let mut verdicts = BTreeMap::new();
    for line in lines.filter(|l| l["type"] == "answer") {
        let Some(step) = line["step"].as_str() else {
            continue;
        };
        match line["answer"]["verdict"].as_str() {
            Some("pass") => verdicts.insert(step.to_string(), true),
            Some("fail") => verdicts.insert(step.to_string(), false),
            _ => verdicts.remove(step),
        };
    }
    if scripted {
        verdicts.retain(|id, _| !manual.contains(id.as_str()));
    }
    Some(Run {
        platform: platform.into(),
        check: check.into(),
        stamp: stamp.into(),
        time: stamp_time(stamp)?,
        check_file: start["checkFile"].as_str().unwrap_or_default().into(),
        commit: start["commit"].as_str().map(str::to_string),
        verdicts,
    })
}

/// A worktree made on Windows, seen from WSL: its `.git` file names its git folder as `D:/...`, which
/// Linux's git cannot follow. That folder as WSL has it (`/mnt/d/...`), and the worktree's root.
fn windows_worktree(dir: &Path) -> Option<(PathBuf, PathBuf)> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let root = dir.ancestors().find(|d| d.join(".git").exists())?;
    let text = std::fs::read_to_string(root.join(".git")).ok()?;
    let target = text
        .trim()
        .strip_prefix("gitdir:")?
        .trim()
        .replace('\\', "/");
    let (drive, rest) = target.split_once(":/")?;
    (drive.len() == 1 && drive.chars().all(|c| c.is_ascii_alphabetic())).then(|| {
        (
            PathBuf::from(format!("/mnt/{}/{rest}", drive.to_lowercase())),
            root.to_path_buf(),
        )
    })
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let mut command = crate::spawn::helper("git");
    command.arg("-C").arg(dir);
    if let Some((git_dir, root)) = windows_worktree(dir) {
        command
            .arg("--git-dir")
            .arg(git_dir)
            .arg("--work-tree")
            .arg(root);
    }
    let out = command
        .args(args)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The commit the checkout `dir` is at, and whether it has uncommitted changes to tracked files.
pub fn head_commit(dir: &Path) -> Option<(String, bool)> {
    let commit = git(dir, &["rev-parse", "HEAD"])?.trim().to_string();
    let dirty = git(dir, &["status", "--porcelain", "--untracked-files=no"])
        .is_some_and(|s| !s.trim().is_empty());
    Some((commit, dirty))
}

/// The checkout `dir` is in: its root, and the main checkout's (the same but for a worktree).
pub fn checkout_roots(dir: &Path) -> Option<(PathBuf, PathBuf)> {
    let root = PathBuf::from(git(dir, &["rev-parse", "--show-toplevel"])?.trim());
    let common = git(
        dir,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    let common = PathBuf::from(common.trim());
    let main = if common.file_name().is_some_and(|n| n == ".git") {
        common
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or(root.clone())
    } else {
        root.clone()
    };
    Some((root, main))
}

/// The folders the history is read from: `results`, the main checkout's harness-results and each of its
/// worktrees', and `extra`; each once.
pub fn history_dirs(results: &Path, main: Option<&Path>, extra: &[PathBuf]) -> Vec<PathBuf> {
    let mut dirs = vec![results.to_path_buf()];
    if let Some(main) = main {
        dirs.push(main.join("harness-results"));
        if let Ok(entries) = std::fs::read_dir(main.join(".worktrees")) {
            let mut more: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("harness-results"))
                .collect();
            more.sort();
            dirs.extend(more);
        }
    }
    dirs.extend(extra.iter().cloned());
    let mut seen = BTreeSet::new();
    dirs.into_iter()
        .filter(|d| d.is_dir())
        .filter(|d| seen.insert(std::fs::canonicalize(d).unwrap_or(d.clone())))
        .collect()
}

#[derive(Default, Serialize, Deserialize)]
struct IndexEntry {
    len: u64,
    modified: u64,
    run: Option<Run>,
}

/// Every run in `dirs` (each run once, by platform, check and stamp), oldest first; `index` keeps what was
/// read, by log path, so a log is read again only once it changes.
pub fn load_history(dirs: &[PathBuf], index: Option<&Path>) -> Vec<Run> {
    let mut cache: HashMap<String, IndexEntry> = index
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let mut used = HashMap::new();
    let mut runs: BTreeMap<(String, String, String), Run> = BTreeMap::new();
    let entries = |dir: &Path| -> Vec<(String, PathBuf)> {
        let mut list: Vec<(String, PathBuf)> = std::fs::read_dir(dir)
            .map(|d| {
                d.flatten()
                    .filter(|e| e.path().is_dir())
                    .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
                    .collect()
            })
            .unwrap_or_default();
        list.sort();
        list
    };
    for dir in dirs {
        for (platform, pdir) in entries(dir) {
            for (check, cdir) in entries(&pdir) {
                for (stamp, sdir) in entries(&cdir) {
                    let log = sdir.join("log.jsonl");
                    let Ok(meta) = std::fs::metadata(&log) else {
                        continue;
                    };
                    let key = log.to_string_lossy().into_owned();
                    let modified = meta
                        .modified()
                        .ok()
                        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                        .map_or(0, |d| d.as_secs());
                    let entry = match cache.remove(&key) {
                        Some(e) if e.len == meta.len() && e.modified == modified => e,
                        _ => IndexEntry {
                            len: meta.len(),
                            modified,
                            run: std::fs::read_to_string(&log)
                                .ok()
                                .and_then(|t| parse_log(&platform, &check, &stamp, &t)),
                        },
                    };
                    if let Some(run) = &entry.run {
                        runs.entry((platform.clone(), check.clone(), stamp.clone()))
                            .or_insert_with(|| run.clone());
                    }
                    used.insert(key, entry);
                }
            }
        }
    }
    if let Some(index) = index {
        if let Ok(text) = serde_json::to_string(&used) {
            let _ = std::fs::write(index, text);
        }
    }
    let mut list: Vec<Run> = runs.into_values().collect();
    list.sort_by(|a, b| (a.time, &a.stamp).cmp(&(b.time, &b.stamp)));
    list
}

/// A reflog's lines (`git reflog --date=unix --format="%H %gd"`: `<sha> HEAD@{<time>}`), newest first.
pub fn parse_reflog(text: &str) -> Vec<(i64, String)> {
    text.lines()
        .filter_map(|l| {
            let (sha, rest) = l.trim().split_once(' ')?;
            let time = rest.split_once("@{")?.1.strip_suffix('}')?.parse().ok()?;
            (sha.len() >= 7).then(|| (time, sha.to_string()))
        })
        .collect()
}

/// Checkout `dir`'s HEAD reflog, read from its file (`<git folder>/logs/HEAD`, a worktree's in its own git
/// folder) and given as `git reflog --date=unix --format="%H %gd"` gives it, newest first. No git is run:
/// a history read for every check list's run touches every checkout, and reading the files costs nothing.
pub fn head_reflog(dir: &Path) -> Option<String> {
    let dot = dir.join(".git");
    let git_dir = if dot.is_dir() {
        dot
    } else {
        let text = std::fs::read_to_string(&dot).ok()?;
        let target = text
            .trim()
            .strip_prefix("gitdir:")?
            .trim()
            .replace('\\', "/");
        let path = PathBuf::from(&target);
        if path.is_absolute() && path.exists() {
            path
        } else if let Some((drive, rest)) = target.split_once(":/").filter(|(d, _)| d.len() == 1) {
            // A worktree made on Windows, read under WSL.
            PathBuf::from(format!("/mnt/{}/{rest}", drive.to_lowercase()))
        } else {
            dir.join(target)
        }
    };
    let text = std::fs::read_to_string(git_dir.join("logs").join("HEAD")).ok()?;
    Some(reflog_lines(&text))
}

/// A reflog file's lines (`<old> <new> <name> <<email>> <time> <zone>\t<message>`) as `%H HEAD@{<time>}`
/// lines, newest first, as `git reflog` shows them: an entry whose new hash is all zeros (HEAD's branch
/// renamed or deleted: "Branch: renamed refs/heads/master to refs/heads/main") points at no commit, and git
/// leaves it out, so this does too. A line's CR (a file written with CRLF) and its message, tabs and all,
/// are not read.
pub fn reflog_lines(text: &str) -> String {
    let mut out: Vec<String> = text
        .lines()
        .filter_map(|line| {
            let head = line.trim_end_matches('\r').split('\t').next()?.trim_end();
            let mut words = head.split(' ');
            let _old = words.next()?;
            let new = words.next()?;
            let rest: Vec<&str> = head.rsplitn(3, ' ').collect();
            let time: i64 = rest.get(1)?.parse().ok()?;
            let real = new.len() >= 7
                && new.chars().all(|c| c.is_ascii_hexdigit())
                && new.chars().any(|c| c != '0');
            real.then(|| format!("{new} HEAD@{{{time}}}"))
        })
        .collect();
    out.reverse();
    out.join("\n")
}

/// The commit HEAD was at, at `time`, from a reflog (newest first).
pub fn commit_at(reflog: &[(i64, String)], time: i64) -> Option<String> {
    reflog
        .iter()
        .find(|(t, _)| *t <= time)
        .map(|(_, sha)| sha.clone())
}

/// Each run's commit, for a run whose log does not say it: what its checkout's HEAD was at, at the run's
/// start, from git's reflog (here) or a reflog collected from the machine it ran on.
pub struct Commits<'a> {
    dirs: &'a [PathBuf],
    reflogs: HashMap<String, Vec<(i64, String)>>,
}

impl<'a> Commits<'a> {
    pub fn new(dirs: &'a [PathBuf]) -> Commits<'a> {
        Commits {
            dirs,
            reflogs: HashMap::new(),
        }
    }

    fn reflog(&mut self, run: &Run) -> &[(i64, String)] {
        let file = run.check_file.replace('\\', "/");
        let checkout = file
            .rsplit_once("/harness/checks/")
            .map_or("", |(c, _)| c)
            .to_string();
        let key = format!("{}|{checkout}", run.platform);
        if !self.reflogs.contains_key(&key) {
            let local = PathBuf::from(&checkout);
            // A WSL run's checkout, from Windows: /mnt/d/... is D:/...
            let windows = checkout
                .strip_prefix("/mnt/")
                .and_then(|rest| rest.split_once('/'))
                .filter(|(drive, _)| drive.len() == 1)
                .map(|(drive, rest)| PathBuf::from(format!("{}:/{rest}", drive.to_uppercase())));
            // And a Windows run's, from WSL: D:/... is /mnt/d/...
            let wsl = checkout
                .split_once(":/")
                .filter(|(drive, _)| drive.len() == 1)
                .map(|(drive, rest)| {
                    PathBuf::from(format!("/mnt/{}/{rest}", drive.to_lowercase()))
                });
            let name = checkout.rsplit('/').next().unwrap_or_default().to_string();
            let text = [Some(local), windows, wsl]
                .into_iter()
                .flatten()
                .filter(|p| !checkout.is_empty() && p.join(".git").exists())
                .find_map(|p| head_reflog(&p))
                .or_else(|| {
                    self.dirs.iter().find_map(|d| {
                        std::fs::read_to_string(
                            d.join(&run.platform)
                                .join("reflogs")
                                .join(format!("{name}.txt")),
                        )
                        .ok()
                    })
                })
                .unwrap_or_default();
            self.reflogs.insert(key.clone(), parse_reflog(&text));
        }
        &self.reflogs[&key]
    }

    /// Fills in each run's commit where its log has none.
    pub fn fill(&mut self, runs: &mut [Run]) {
        for run in runs.iter_mut().filter(|r| r.commit.is_none()) {
            let time = run.time;
            run.commit = commit_at(self.reflog(run), time);
        }
    }
}

/// The repository the plan compares against: what changed since a commit, and a file as it was there.
pub struct Repo {
    pub root: PathBuf,
    /// The commit compared against, in place of the working tree (a replay of the history).
    pub at: Option<String>,
    changed: HashMap<(String, Option<String>), Option<Vec<String>>>,
    files: HashMap<(String, String), Option<String>>,
}

impl Repo {
    pub fn new(root: PathBuf) -> Repo {
        Repo {
            root,
            at: None,
            changed: HashMap::new(),
            files: HashMap::new(),
        }
    }

    /// The paths that differ between `commit` and the working tree (untracked files too), or `at`; none
    /// if the commit is not in this repository.
    pub fn changed_since(&mut self, commit: &str) -> Option<Vec<String>> {
        let key = (commit.to_string(), self.at.clone());
        if !self.changed.contains_key(&key) {
            let spec = format!("{commit}^{{commit}}");
            let known = git(&self.root, &["cat-file", "-e", &spec]).is_some();
            let paths = known
                .then(|| {
                    let (tracked, untracked) = match &self.at {
                        Some(at) => (
                            git(&self.root, &["diff", "--name-only", commit, at, "--"])?,
                            String::new(),
                        ),
                        None => (
                            git(&self.root, &["diff", "--name-only", commit, "--"])?,
                            git(&self.root, &["ls-files", "--others", "--exclude-standard"])?,
                        ),
                    };
                    let mut all: Vec<String> = tracked
                        .lines()
                        .chain(untracked.lines())
                        .map(|l| l.trim().to_string())
                        .filter(|l| !l.is_empty())
                        .collect();
                    all.sort();
                    all.dedup();
                    Some(all)
                })
                .flatten();
            self.changed.insert(key.clone(), paths);
        }
        self.changed[&key].clone()
    }

    /// `path` (from the root) as it was at `commit`.
    pub fn file_at(&mut self, commit: &str, path: &str) -> Option<String> {
        let key = (commit.to_string(), path.to_string());
        if !self.files.contains_key(&key) {
            let spec = format!("{commit}:{path}");
            let text = git(&self.root, &["show", &spec]);
            self.files.insert(key.clone(), text);
        }
        self.files[&key].clone()
    }
}

/// A step's verdict in one run, for its classification.
#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub time: i64,
    pub commit: Option<String>,
    pub passed: bool,
}

/// Why a step runs.
#[derive(Clone, Debug, PartialEq)]
pub enum Reason {
    /// A start-up step, or one marked `"always": true`.
    Always(String),
    /// It has never passed on this platform.
    New,
    /// Not yet stable: its passes in a row here, and their distinct commits, of the rules'.
    NotStable {
        streak: usize,
        commits: usize,
        of: (usize, usize),
    },
    /// A failure here within the quiet days.
    RecentFailure { time: i64, quiet_days: i64 },
    /// A failure on a platform since its last pass here.
    FailedSince { platform: String, time: i64 },
    /// A path it watches changed since the commit of its last pass.
    Changed { since: String, paths: Vec<String> },
    /// A shared path its check depends on changed since then.
    Shared {
        group: String,
        since: String,
        paths: Vec<String>,
    },
    /// Its check-list entry is not what it was at its last pass (or the step is new since).
    Edited { since: String },
    /// What changed since its last pass is not known (its commit is not known, or not here).
    Unknown(String),
}

fn short(commit: &str) -> &str {
    commit.get(..7).unwrap_or(commit)
}

fn paths_text(paths: &[String]) -> String {
    let mut text = paths.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
    if paths.len() > 3 {
        text.push_str(&format!(" (+{} more)", paths.len() - 3));
    }
    text
}

impl Reason {
    pub fn text(&self, platform: &str) -> String {
        match self {
            Reason::Always(why) => why.clone(),
            Reason::New => format!("new: no pass on {platform} yet"),
            Reason::NotStable {
                streak,
                commits,
                of: (runs, of_commits),
            } => format!(
                "not yet stable: {streak} passes in a row of {runs}, on {commits} commits of {of_commits}"
            ),
            Reason::RecentFailure { time, quiet_days } => format!(
                "failed on {platform} {}, within {quiet_days} days",
                date(*time)
            ),
            Reason::FailedSince { platform, time } => {
                format!("failed on {platform} {}, since its last pass", date(*time))
            }
            Reason::Changed { since, paths } => {
                format!("changed code since {}: {}", short(since), paths_text(paths))
            }
            Reason::Shared {
                group,
                since,
                paths,
            } => format!(
                "shared {group} changed since {}: {}",
                short(since),
                paths_text(paths)
            ),
            Reason::Edited { since } => {
                format!("its check-list entry changed since {}", short(since))
            }
            Reason::Unknown(why) => why.clone(),
        }
    }
}

/// Where a step stands.
#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    /// Runs every run, for these reasons.
    Active(Vec<Reason>),
    /// Stable, and due: its last pass here is its rules' due days old (or this is a release run).
    Due {
        last_pass: i64,
        release: bool,
        due_days: i64,
    },
    /// Stable, and not due until then.
    NotDue { next_due: i64 },
}

/// What is known of a step, for its classification.
#[derive(Clone, Debug, Default)]
pub struct Facts {
    /// Its verdicts on this platform, oldest first.
    pub here: Vec<Outcome>,
    /// Its failures on every platform (this one too): platform and time.
    pub failures: Vec<(String, i64)>,
    /// A start-up step's or an `always` one's why.
    pub always: Option<String>,
}

/// What changed since a commit, for a step: its watched paths, its check's shared groups, its entry.
pub struct Changes {
    pub watched: Vec<String>,
    pub shared: Vec<(String, Vec<String>)>,
    pub edited: bool,
}

/// A step's passes in a row here, from the latest, and their distinct known commits.
pub fn streak(here: &[Outcome]) -> (usize, usize) {
    let run: Vec<&Outcome> = here.iter().rev().take_while(|o| o.passed).collect();
    let commits: BTreeSet<&str> = run.iter().filter_map(|o| o.commit.as_deref()).collect();
    (run.len(), commits.len())
}

/// A step's status on a platform at `now`: `changes` gives what changed since a commit (none when that
/// is not known).
pub fn classify(
    facts: &Facts,
    rules: &Rules,
    platform: &str,
    now: i64,
    release: bool,
    mut changes: impl FnMut(&str) -> Option<Changes>,
) -> Status {
    if let Some(why) = &facts.always {
        return Status::Active(vec![Reason::Always(why.clone())]);
    }
    let Some(last) = facts.here.iter().rev().find(|o| o.passed) else {
        return Status::Active(vec![Reason::New]);
    };
    let mut reasons = Vec::new();
    let (streak, commits) = streak(&facts.here);
    if streak < rules.runs || commits < rules.commits {
        reasons.push(Reason::NotStable {
            streak,
            commits,
            of: (rules.runs, rules.commits),
        });
    }
    if let Some(&(_, time)) = facts
        .failures
        .iter()
        .filter(|(p, t)| p == platform && *t > now - rules.quiet_days * DAY)
        .max_by_key(|(_, t)| *t)
    {
        reasons.push(Reason::RecentFailure {
            time,
            quiet_days: rules.quiet_days,
        });
    }
    let mut since: Vec<&(String, i64)> = facts
        .failures
        .iter()
        .filter(|(_, t)| *t > last.time)
        .collect();
    since.sort_by_key(|(_, t)| std::cmp::Reverse(*t));
    let mut named = BTreeSet::new();
    for (p, t) in since {
        // Here, a failure since its last pass breaks its streak; a recent one is said already.
        if p != platform && named.insert(p.as_str()) {
            reasons.push(Reason::FailedSince {
                platform: p.clone(),
                time: *t,
            });
        }
    }
    match last.commit.as_deref() {
        None => reasons.push(Reason::Unknown(
            "the commit of its last pass is not known".into(),
        )),
        Some(commit) => match changes(commit) {
            None => reasons.push(Reason::Unknown(format!(
                "the commit of its last pass ({}) is not in this repository",
                short(commit)
            ))),
            Some(c) => {
                if !c.watched.is_empty() {
                    reasons.push(Reason::Changed {
                        since: commit.into(),
                        paths: c.watched,
                    });
                }
                for (group, paths) in c.shared {
                    reasons.push(Reason::Shared {
                        group,
                        since: commit.into(),
                        paths,
                    });
                }
                if c.edited {
                    reasons.push(Reason::Edited {
                        since: commit.into(),
                    });
                }
            }
        },
    }
    if !reasons.is_empty() {
        Status::Active(reasons)
    } else if release || now - last.time >= rules.due_days * DAY {
        Status::Due {
            last_pass: last.time,
            release,
            due_days: rules.due_days,
        }
    } else {
        Status::NotDue {
            next_due: last.time + rules.due_days * DAY,
        }
    }
}

/// One step in a plan.
#[derive(Clone, Debug)]
pub struct StepPlan {
    pub id: String,
    pub kind: Kind,
    /// On this platform (its `platforms`), and taken by this run (release, focus).
    pub here: bool,
    /// On this platform, but it takes the focus and the run does not allow it (no --allow-focus).
    pub focus_held: bool,
    pub status: Status,
    /// Its passes in a row here and their commits, and its last pass.
    pub streak: (usize, usize),
    pub last_pass: Option<i64>,
    /// Whether the run takes it.
    pub runs: bool,
}

impl StepPlan {
    /// What the plan says of it: active (with why), due, or not due.
    pub fn text(&self, platform: &str) -> String {
        match &self.status {
            Status::Active(reasons) => format!(
                "active: {}",
                reasons
                    .iter()
                    .map(|r| r.text(platform))
                    .collect::<Vec<_>>()
                    .join("; ")
            ),
            Status::Due { release: true, .. } => "due: a release run takes every step".into(),
            Status::Due {
                last_pass,
                due_days,
                ..
            } => format!(
                "due: last passed {}, every {due_days} days",
                date(*last_pass)
            ),
            Status::NotDue { next_due } => format!("regression: next due {}", date(*next_due)),
        }
    }

    pub fn stable(&self) -> bool {
        !matches!(self.status, Status::Active(_))
    }
}

/// A check list's plan on a platform.
#[derive(Clone, Debug)]
pub struct CheckPlan {
    pub check: String,
    pub platform: String,
    /// The runs of the check here in the history.
    pub runs: usize,
    pub steps: Vec<StepPlan>,
    /// --all: every step.
    pub all: bool,
}

impl CheckPlan {
    /// Whether the check runs at all: a step active (a start-up one alone is not enough) or due, or --all.
    pub fn selected(&self) -> bool {
        self.all
            || self
                .steps
                .iter()
                .any(|s| s.here && s.runs && !s.start_up_only())
    }

    pub fn step(&self, id: &str) -> Option<&StepPlan> {
        self.steps.iter().find(|s| s.id == id)
    }

    /// Whether the run takes step `id` (every step not in the plan).
    pub fn runs(&self, id: &str) -> bool {
        self.all || self.step(id).is_none_or(|s| s.runs)
    }

    /// The earliest date a step not taken is due.
    pub fn next_due(&self) -> Option<i64> {
        self.steps
            .iter()
            .filter_map(|s| match s.status {
                Status::NotDue { next_due } => Some(next_due),
                _ => None,
            })
            .min()
    }

    /// The console's listing: a line per step, then what the run takes.
    pub fn listing(&self) -> String {
        let mut out = format!(
            "{} on {} ({} runs in the history){}\n",
            self.check,
            self.platform,
            self.runs,
            if self.all { ", --all: every step" } else { "" }
        );
        let width = self.steps.iter().map(|s| s.id.len()).max().unwrap_or(0);
        for s in &self.steps {
            let kind = if s.kind == Kind::Auto {
                "auto"
            } else {
                "manual"
            };
            let text = if s.here && s.runs && matches!(s.status, Status::NotDue { .. }) {
                format!("{} (runs: its check runs)", s.text(&self.platform))
            } else if s.here {
                s.text(&self.platform)
            } else if s.focus_held {
                crate::results::TAKES_FOCUS.into()
            } else {
                "not on this platform".into()
            };
            let runs = if !s.here {
                " "
            } else if s.runs || self.all {
                "+"
            } else {
                "-"
            };
            out.push_str(&format!("  {runs} {:width$}  {kind:6}  {text}\n", s.id));
        }
        let taken = |kind: Kind| {
            let all = self.steps.iter().filter(|s| s.here && s.kind == kind);
            let n = all.clone().count();
            let r = all.filter(|s| s.runs || self.all).count();
            (r, n)
        };
        let (auto, autos) = taken(Kind::Auto);
        let (manual, manuals) = taken(Kind::Manual);
        if self.selected() {
            out.push_str(&format!(
                "  runs: {auto} of {autos} automatic steps, {manual} of {manuals} manual\n"
            ));
        } else if autos + manuals == 0 {
            out.push_str("  nothing to run: no step of it runs on this platform\n");
        } else {
            out.push_str(&format!(
                "  nothing to run: every step stable and not due{}; --all runs it\n",
                self.next_due()
                    .map(|t| format!(" (the first due {})", date(t)))
                    .unwrap_or_default()
            ));
        }
        out
    }
}

impl StepPlan {
    fn start_up_only(&self) -> bool {
        matches!(&self.status, Status::Active(r) if r == &[Reason::Always(START_UP.into())])
    }
}

/// What a start-up step's reason says.
pub const START_UP: &str = "always: the start-up step";

/// The platform a results label names, for a step's `platforms`.
pub fn platform_of(label: &str) -> Platform {
    match label {
        "windows" => Platform {
            os: "windows".into(),
            wsl: false,
        },
        "wsl" => Platform {
            os: "linux".into(),
            wsl: true,
        },
        "mac" | "macos" => Platform {
            os: "macos".into(),
            wsl: false,
        },
        "perfbox" | "linux" => Platform {
            os: "linux".into(),
            wsl: false,
        },
        _ => Platform::here(),
    }
}

/// A check list's entry JSON, without what only the schedule reads, for comparing across commits.
fn entry_value(mut value: Value) -> Value {
    if let Some(map) = value.as_object_mut() {
        for key in ["watches", "always", "dependsOn", "title", "description"] {
            map.remove(key);
        }
    }
    value
}

/// The check list's own fields (not its steps) and each step's entry, by id.
fn entries(text: &str) -> Option<(Value, HashMap<String, Value>)> {
    let mut value: Value = serde_json::from_str(text).ok()?;
    let steps = value.as_object_mut()?.remove("steps")?;
    let steps = steps
        .as_array()?
        .iter()
        .filter_map(|s| Some((s["id"].as_str()?.to_string(), entry_value(s.clone()))))
        .collect();
    Some((entry_value(value), steps))
}

/// What the plan reads: the history, the repository, the time.
pub struct Context {
    pub history: Vec<Run>,
    pub repo: Option<Repo>,
    pub now: i64,
}

/// The plan for `check` (its file `path`) on `platform`.
pub fn plan(
    ctx: &mut Context,
    check: &CheckList,
    path: &Path,
    platform: &str,
    release: bool,
    allow_focus: bool,
    all: bool,
) -> CheckPlan {
    let here_platform = platform_of(platform);
    // The runs before now (all of them, but in a replay).
    let runs: Vec<&Run> = ctx
        .history
        .iter()
        .filter(|r| r.check == check.name && r.time < ctx.now)
        .collect();
    let relative = ctx.repo.as_ref().and_then(|repo| {
        let abs = std::fs::canonicalize(path).ok()?;
        let root = std::fs::canonicalize(&repo.root).ok()?;
        Some(
            abs.strip_prefix(root)
                .ok()?
                .to_string_lossy()
                .replace('\\', "/"),
        )
    });
    let current = match (ctx.repo.as_mut(), &relative) {
        (Some(repo), Some(own)) if repo.at.is_some() => {
            let at = repo.at.clone().unwrap_or_default();
            repo.file_at(&at, own)
        }
        _ => std::fs::read_to_string(path).ok(),
    }
    .and_then(|t| entries(&t));
    let shared: Vec<&Shared> = SHARED
        .iter()
        .filter(|g| g.name == "harness" || check.depends_on.iter().any(|d| d == g.name))
        .collect();
    let mut steps = Vec::new();
    for (index, step) in check.steps.iter().enumerate() {
        let facts = facts_of(step, index, &runs, platform);
        let watches: Vec<String> = match (&step.watches, check.watches.is_empty()) {
            (Some(w), _) => w.clone(),
            (None, false) => check.watches.clone(),
            (None, true) => WATCH_ALL.iter().map(|s| s.to_string()).collect(),
        };
        let repo = &mut ctx.repo;
        let current = &current;
        let relative = &relative;
        let status = classify(
            &facts,
            &Rules::of(step.kind),
            platform,
            ctx.now,
            release,
            |commit| {
                let repo = repo.as_mut()?;
                let changed = repo.changed_since(commit)?;
                let own = relative.as_deref();
                let watched: Vec<String> = matching(&watches, &changed)
                    .into_iter()
                    .filter(|p| Some(p.as_str()) != own)
                    .collect();
                let shared = shared
                    .iter()
                    .filter(|g| step.kind == Kind::Auto || !g.broad)
                    .filter_map(|g| {
                        let globs: Vec<String> = g.globs.iter().map(|g| g.to_string()).collect();
                        let paths = matching(&globs, &changed);
                        (!paths.is_empty()).then(|| (g.name.to_string(), paths))
                    })
                    .collect();
                let edited = match (own, current) {
                    (Some(own), Some((list, steps))) if changed.iter().any(|p| p == own) => {
                        match repo.file_at(commit, own).as_deref().and_then(entries) {
                            Some((old_list, old_steps)) => {
                                old_list != *list || old_steps.get(&step.id) != steps.get(&step.id)
                            }
                            None => true,
                        }
                    }
                    _ => false,
                };
                Some(Changes {
                    watched,
                    shared,
                    edited,
                })
            },
        );
        let (streak, _) = streak(&facts.here);
        let commits = streak_commits(&facts.here);
        let last_pass = facts.here.iter().rev().find(|o| o.passed).map(|o| o.time);
        let runs_it = !matches!(status, Status::NotDue { .. });
        steps.push(StepPlan {
            id: step.id.clone(),
            kind: step.kind,
            here: step.here(&here_platform, release, allow_focus),
            focus_held: step.focus_held(&here_platform, release, allow_focus),
            status,
            streak: (streak, commits),
            last_pass,
            runs: runs_it,
        });
    }
    // The automatic steps set up what the steps after them use: in a check that runs, every one runs.
    let any = steps.iter().any(|s| s.here && s.runs && !s.start_up_only());
    for s in steps.iter_mut().filter(|s| s.kind == Kind::Auto) {
        s.runs = any;
    }
    CheckPlan {
        check: check.name.clone(),
        platform: platform.into(),
        runs: runs.iter().filter(|r| r.platform == platform).count(),
        steps,
        all,
    }
}

fn streak_commits(here: &[Outcome]) -> usize {
    streak(here).1
}

fn facts_of(step: &Step, index: usize, runs: &[&Run], platform: &str) -> Facts {
    let mut facts = Facts::default();
    for run in runs {
        let Some(&passed) = run.verdicts.get(&step.id) else {
            continue;
        };
        if !passed {
            facts.failures.push((run.platform.clone(), run.time));
        }
        if run.platform == platform {
            facts.here.push(Outcome {
                time: run.time,
                commit: run.commit.clone(),
                passed,
            });
        }
    }
    facts.always = if step.always {
        Some("always: marked so".into())
    } else if index == 0 && step.kind == Kind::Auto {
        Some(START_UP.into())
    } else {
        None
    };
    facts
}

/// A replay of the history: for each run in which a person answered manual steps (not a scripted user),
/// on a known commit, which of them the schedule would have asked, from the runs before it and what had
/// changed by that run's commit. Per platform: the runs, the manual steps answered, and those it would
/// have asked.
pub fn replay(
    history: &[Run],
    checks: &[(CheckList, PathBuf)],
    root: &Path,
) -> BTreeMap<String, (usize, usize, usize)> {
    let mut ctx = Context {
        history: history.to_vec(),
        repo: Some(Repo::new(root.to_path_buf())),
        now: 0,
    };
    let mut out: BTreeMap<String, (usize, usize, usize)> = BTreeMap::new();
    for run in history {
        let Some(commit) = &run.commit else {
            continue;
        };
        let Some((check, path)) = checks.iter().find(|(c, _)| c.name == run.check) else {
            continue;
        };
        let answered: Vec<&String> = check
            .manual_steps()
            .map(|s| &s.id)
            .filter(|id| run.verdicts.contains_key(*id))
            .collect();
        if answered.is_empty() {
            continue;
        }
        if let Some(repo) = ctx.repo.as_mut() {
            repo.at = Some(commit.clone());
        }
        ctx.now = run.time;
        let plan = plan(&mut ctx, check, path, &run.platform, false, true, false);
        let e = out.entry(run.platform.clone()).or_default();
        e.0 += 1;
        e.1 += answered.len();
        e.2 += answered.iter().filter(|id| plan.runs(id)).count();
    }
    out
}

/// The regression report (regression-report.md): per check and platform with history, the stable steps
/// and their streaks, the active ones and why, and the manual steps a run would ask today.
pub fn report(
    plans: &[CheckPlan],
    replayed: &BTreeMap<String, (usize, usize, usize)>,
    dirs: &[PathBuf],
    history: usize,
    now: i64,
) -> String {
    let mut out = format!(
        "# Regression report\n\nWritten {} from {history} runs in {} results folders. The rules: an automatic step is {}; a manual step is {}. A stable step runs in every --release run too; it is active again, every run, when a path its check watches or a shared path it depends on changed since the commit of its last pass, when its check-list entry changed, or when it failed on any platform since that pass. A check's first (start-up) step and any marked `\"always\": true` always run.\n\n",
        date(now),
        dirs.len(),
        Rules::of(Kind::Auto).text(),
        Rules::of(Kind::Manual).text()
    );
    // The shrink: manual steps a run would ask, per platform.
    let mut platforms: BTreeMap<&str, (usize, usize, usize, usize)> = BTreeMap::new();
    for p in plans {
        let e = platforms.entry(p.platform.as_str()).or_default();
        for s in p.steps.iter().filter(|s| s.here && s.kind == Kind::Manual) {
            e.0 += 1;
            if s.runs {
                e.1 += 1;
            }
        }
        for s in p.steps.iter().filter(|s| s.here && s.kind == Kind::Auto) {
            e.2 += 1;
            if s.stable() {
                e.3 += 1;
            }
        }
    }
    out.push_str("## Manual steps asked today\n\n| Platform | Manual steps asked | Of | Automatic steps stable | Of |\n|---|---|---|---|---|\n");
    for (p, (all, asked, autos, stable)) in &platforms {
        out.push_str(&format!("| {p} | {asked} | {all} | {stable} | {autos} |\n"));
    }
    out.push_str("\nOnly checks with history on a platform are counted there.\n");
    out.push_str("\n## The history replayed\n\nEach past run in which a person answered manual steps, on a known commit: which of those steps the schedule would have asked, from the runs before it and what had changed by its commit.\n\n| Platform | Runs | Manual answers | Would have asked | Shrink |\n|---|---|---|---|---|\n");
    for (p, (runs, answered, asked)) in replayed {
        let shrink = if *answered > 0 {
            100 * (answered - asked) / answered
        } else {
            0
        };
        out.push_str(&format!(
            "| {p} | {runs} | {answered} | {asked} | {shrink}% |\n"
        ));
    }
    for p in plans {
        out.push_str(&format!(
            "\n## {} on {} ({} runs)\n\n",
            p.check, p.platform, p.runs
        ));
        let stable: Vec<&StepPlan> = p.steps.iter().filter(|s| s.here && s.stable()).collect();
        if stable.is_empty() {
            out.push_str("Stable: none.\n\n");
        } else {
            out.push_str("Stable:\n\n");
            for s in stable {
                out.push_str(&format!(
                    "- {} ({}): {} passes in a row on {} commits, last {}; {}\n",
                    s.id,
                    if s.kind == Kind::Auto {
                        "auto"
                    } else {
                        "manual"
                    },
                    s.streak.0,
                    s.streak.1,
                    s.last_pass.map(date).unwrap_or_default(),
                    s.text(&p.platform)
                ));
            }
            out.push('\n');
        }
        let active: Vec<&StepPlan> = p.steps.iter().filter(|s| s.here && !s.stable()).collect();
        if !active.is_empty() {
            out.push_str("Active:\n\n");
            for s in active {
                out.push_str(&format!(
                    "- {} ({}, {} in a row): {}\n",
                    s.id,
                    if s.kind == Kind::Auto {
                        "auto"
                    } else {
                        "manual"
                    },
                    s.streak.0,
                    s.text(&p.platform)
                ));
            }
        }
        out.push_str(if p.selected() {
            "\nA run today: runs.\n"
        } else {
            "\nA run today: nothing to run.\n"
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;

    fn pass(days_ago: i64, commit: &str) -> Outcome {
        Outcome {
            time: NOW - days_ago * DAY,
            commit: Some(commit.into()),
            passed: true,
        }
    }

    fn fail(days_ago: i64) -> Outcome {
        Outcome {
            time: NOW - days_ago * DAY,
            commit: Some("f".into()),
            passed: false,
        }
    }

    fn classify_auto(
        facts: &Facts,
        platform: &str,
        now: i64,
        release: bool,
        changes: impl FnMut(&str) -> Option<Changes>,
    ) -> Status {
        classify(facts, &AUTO, platform, now, release, changes)
    }

    fn nothing(_: &str) -> Option<Changes> {
        Some(Changes {
            watched: vec![],
            shared: vec![],
            edited: false,
        })
    }

    fn stable_here(last_days_ago: i64) -> Facts {
        Facts {
            here: (0..5)
                .map(|i| pass(last_days_ago + 4 - i, ["a", "b", "c", "c", "d"][i as usize]))
                .collect(),
            ..Facts::default()
        }
    }

    #[test]
    fn globs_match_within_and_across_segments() {
        assert!(glob_match("src/settings*.ts", "src/settings-panel.ts"));
        assert!(!glob_match("src/settings*.ts", "src/x/settings.ts"));
        assert!(glob_match("vendor/xterm/**", "vendor/xterm/src/a/b.ts"));
        assert!(glob_match("src/**/tab-*.ts", "src/tab-look.ts"));
        assert!(glob_match("src/?ab.ts", "src/tab.ts"));
        assert!(!glob_match("src/keys/**", "src/keys.ts"));
        assert_eq!(
            matching(
                &["src/tab-*.ts".into()],
                &["src/tab-fit.ts".into(), "src/main.ts".into()]
            ),
            ["src/tab-fit.ts"]
        );
    }

    #[test]
    fn dates_and_stamps_are_utc() {
        assert_eq!(stamp_time("20251108-190005Z"), Some(1_762_628_405));
        assert_eq!(date(1_762_628_405), "2025-11-08");
        assert_eq!(date(stamp_time("20240229-000000Z").unwrap()), "2024-02-29");
        assert_eq!(stamp_time("2025-11-08"), None);
    }

    #[test]
    fn a_log_gives_each_steps_last_verdict_and_not_a_scripted_users() {
        let log = [
            r#"{"type":"run.start","checkFile":"D:\\r\\harness\\checks\\smoke.json","fakeUser":null,"commit":"abc1234","steps":[{"id":"a","kind":"auto"},{"id":"look","kind":"manual"}]}"#,
            r#"{"type":"answer","step":"a","answer":{"verdict":"fail"}}"#,
            r#"{"type":"answer","step":"a","answer":{"verdict":"pass"}}"#,
            r#"{"type":"answer","step":"look","answer":{"verdict":"skip"}}"#,
        ]
        .join("\n");
        let run = parse_log("windows", "smoke", "20251108-190005Z", &log).unwrap();
        assert_eq!(run.commit.as_deref(), Some("abc1234"));
        assert_eq!(run.verdicts, BTreeMap::from([("a".to_string(), true)]));
        let scripted = log
            .replace(r#""fakeUser":null"#, r#""fakeUser":"f.json""#)
            .replace(
                r#""look","answer":{"verdict":"skip"}"#,
                r#""look","answer":{"verdict":"pass"}"#,
            );
        let run = parse_log("windows", "smoke", "20251108-190005Z", &scripted).unwrap();
        assert!(!run.verdicts.contains_key("look"));
        assert!(parse_log("windows", "smoke", "x", "{}").is_none());
    }

    #[test]
    fn a_reflog_file_reads_as_git_gives_it() {
        let a = "aaa1111aaa1111aaa1111aaa1111aaa1111aaa11";
        let b = "bbb2222bbb2222bbb2222bbb2222bbb2222bbb22";
        let c = "ccc3333ccc3333ccc3333ccc3333ccc3333ccc33";
        let zero = "0".repeat(40);
        let file = [
            format!("{zero} {a} Sean Dunn <s@x> 100 -0500\tclone: from x"),
            // CRLF, and a tab in the message.
            format!("{a} {b} Sean Dunn <s@x> 200 -0500\tcommit: a\tb\r"),
            // HEAD's branch renamed, in the same second as the entry before it: no commit, left out.
            format!("{b} {zero} Sean Dunn <s@x> 200 -0400\tBranch: renamed refs/heads/master to refs/heads/main"),
            // Two entries in one second: the later one is HEAD from that second on.
            format!("{b} {a} Sean Dunn <s@x> 300 -0500\tcheckout: moving from main to x"),
            format!("{a} {c} Sean Dunn <s@x> 300 -0500\tcheckout: moving from x to y"),
            // No message at all.
            format!("{c} {b} Sean Dunn <s@x> 400 -0500"),
            String::new(),
        ]
        .join("\n");
        let log = parse_reflog(&reflog_lines(&file));
        assert_eq!(log.len(), 5, "{log:?}");
        let at = |t| commit_at(&log, t);
        assert_eq!(at(99), None);
        assert_eq!(at(150).as_deref(), Some(a));
        assert_eq!(at(250).as_deref(), Some(b));
        assert_eq!(at(300).as_deref(), Some(c));
        assert_eq!(at(1000).as_deref(), Some(b));
        // This checkout's own (or TERMPAPER_TEST_REFLOG_CHECKOUT's), against git: the same commit at every
        // time either knows of, and between.
        let here = std::env::var_os("TERMPAPER_TEST_REFLOG_CHECKOUT")
            .map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
        if let (Some(file), Some(git)) = (
            head_reflog(&here),
            git(&here, &["reflog", "--date=unix", "--format=%H %gd"]),
        ) {
            let (file, git) = (parse_reflog(&file), parse_reflog(&git));
            for &(t, _) in file.iter().chain(&git) {
                for t in [t - 1, t, t + 1] {
                    assert_eq!(commit_at(&file, t), commit_at(&git, t), "at {t}");
                }
            }
        }
    }

    #[test]
    fn a_reflog_gives_the_commit_at_a_time() {
        let log = parse_reflog("ccc0000 HEAD@{300}\nbbb0000 HEAD@{200}\naaa0000 HEAD@{100}\n");
        assert_eq!(commit_at(&log, 250).as_deref(), Some("bbb0000"));
        assert_eq!(commit_at(&log, 300).as_deref(), Some("ccc0000"));
        assert_eq!(commit_at(&log, 50), None);
    }

    #[test]
    fn a_step_is_stable_after_five_passes_over_three_commits() {
        assert_eq!(
            classify_auto(&stable_here(1), "windows", NOW, false, nothing),
            Status::NotDue {
                next_due: NOW - DAY + 7 * DAY
            }
        );
        // Four passes in a row, after a failure long ago.
        let mut four = stable_here(1);
        four.here[0] = fail(30);
        assert_eq!(
            classify_auto(&four, "windows", NOW, false, nothing),
            Status::Active(vec![Reason::NotStable {
                streak: 4,
                commits: 3,
                of: (5, 3)
            }])
        );
        // Five passes, all on two commits.
        let mut two = stable_here(1);
        for (i, o) in two.here.iter_mut().enumerate() {
            o.commit = Some(if i % 2 == 0 { "x" } else { "y" }.into());
        }
        assert!(matches!(
            classify_auto(&two, "windows", NOW, false, nothing),
            Status::Active(r) if r == vec![Reason::NotStable { streak: 5, commits: 2, of: (5, 3) }]
        ));
        assert_eq!(
            classify_auto(&Facts::default(), "windows", NOW, false, nothing),
            Status::Active(vec![Reason::New])
        );
    }

    #[test]
    fn a_failure_within_the_quiet_days_keeps_it_active() {
        let mut facts = stable_here(1);
        facts.here.insert(0, fail(10));
        facts.failures.push(("windows".into(), NOW - 10 * DAY));
        assert_eq!(
            classify_auto(&facts, "windows", NOW, false, nothing),
            Status::Active(vec![Reason::RecentFailure {
                time: NOW - 10 * DAY,
                quiet_days: 14
            }])
        );
        facts.failures[0].1 = NOW - 20 * DAY;
        assert!(matches!(
            classify_auto(&facts, "windows", NOW, false, nothing),
            Status::NotDue { .. }
        ));
    }

    #[test]
    fn a_failure_elsewhere_since_its_last_pass_makes_it_active() {
        let mut facts = stable_here(3);
        facts.failures.push(("mac".into(), NOW - DAY));
        assert_eq!(
            classify_auto(&facts, "windows", NOW, false, nothing),
            Status::Active(vec![Reason::FailedSince {
                platform: "mac".into(),
                time: NOW - DAY
            }])
        );
        // One before its last pass here does not.
        facts.failures[0].1 = NOW - 5 * DAY;
        assert!(matches!(
            classify_auto(&facts, "windows", NOW, false, nothing),
            Status::NotDue { .. }
        ));
    }

    #[test]
    fn a_change_since_its_last_pass_makes_it_active() {
        let facts = stable_here(1);
        let status = classify_auto(&facts, "windows", NOW, false, |commit| {
            assert_eq!(commit, "d");
            Some(Changes {
                watched: vec!["src/tab-fit.ts".into()],
                shared: vec![("xterm".into(), vec!["vendor/xterm/a.ts".into()])],
                edited: true,
            })
        });
        let Status::Active(reasons) = status else {
            panic!("{status:?}")
        };
        let texts: Vec<String> = reasons.iter().map(|r| r.text("windows")).collect();
        assert_eq!(
            texts,
            [
                "changed code since d: src/tab-fit.ts",
                "shared xterm changed since d: vendor/xterm/a.ts",
                "its check-list entry changed since d",
            ]
        );
        // Its last pass's commit not here: not known, so active.
        assert!(matches!(
            classify_auto(&facts, "windows", NOW, false, |_| None),
            Status::Active(r) if matches!(r[..], [Reason::Unknown(_)])
        ));
    }

    #[test]
    fn a_stable_step_is_due_every_seven_days_and_in_a_release_run() {
        assert_eq!(
            classify_auto(&stable_here(7), "windows", NOW, false, nothing),
            Status::Due {
                last_pass: NOW - 7 * DAY,
                release: false,
                due_days: 7
            }
        );
        assert_eq!(
            classify_auto(&stable_here(1), "windows", NOW, true, nothing),
            Status::Due {
                last_pass: NOW - DAY,
                release: true,
                due_days: 7
            }
        );
    }

    #[test]
    fn an_always_step_runs_whatever_its_history() {
        let mut facts = stable_here(1);
        facts.always = Some(START_UP.into());
        assert_eq!(
            classify_auto(&facts, "windows", NOW, false, nothing),
            Status::Active(vec![Reason::Always(START_UP.into())])
        );
    }

    fn check() -> CheckList {
        CheckList::parse(
            &serde_json::json!({
                "name": "smoke", "title": "Smoke", "watches": ["src/tab-*.ts"],
                "steps": [
                    { "id": "start", "title": "T", "text": "x", "kind": "auto", "run": [{ "method": "app.info" }] },
                    { "id": "echo", "title": "T", "text": "x", "kind": "auto", "run": [{ "method": "app.info" }] },
                    { "id": "look", "title": "T", "text": "x", "kind": "manual" },
                    { "id": "feel", "title": "T", "text": "x", "kind": "manual" },
                ]
            })
            .to_string(),
        )
        .unwrap()
    }

    fn runs_of(step_days: &[(&str, i64)]) -> Vec<Run> {
        (0..5)
            .map(|i| Run {
                platform: "windows".into(),
                check: "smoke".into(),
                stamp: format!("s{i}"),
                time: NOW - (5 - i) * DAY,
                commit: Some(format!("c{i}")),
                verdicts: step_days
                    .iter()
                    .filter(|(_, from)| i >= *from)
                    .map(|(id, _)| (id.to_string(), true))
                    .collect(),
                ..Run::default()
            })
            .collect()
    }

    #[test]
    fn a_plan_asks_the_active_manual_steps_and_runs_every_automatic_one_with_them() {
        let check = check();
        // "feel" first ran in the fifth run: one pass, not yet stable.
        let mut ctx = Context {
            history: runs_of(&[("start", 0), ("echo", 0), ("look", 0), ("feel", 4)]),
            repo: None,
            now: NOW,
        };
        let path = Path::new("smoke.json");
        // No repository: what changed is not known, so every step with history is active.
        let plan = plan(&mut ctx, &check, path, "windows", false, false, false);
        assert!(plan.selected());
        assert!(plan.steps.iter().all(|s| s.runs));
        // The classification alone, as a repository with nothing changed would give it.
        let look = &plan.steps[2];
        assert_eq!(look.streak, (5, 5));
        let feel = &plan.steps[3];
        assert!(
            matches!(&feel.status, Status::Active(r) if r.iter().any(|r| matches!(r, Reason::NotStable { streak: 1, .. })))
        );
        assert!(plan
            .listing()
            .contains("runs: 2 of 2 automatic steps, 2 of 2 manual"));
    }

    #[test]
    fn a_check_with_nothing_active_or_due_runs_nothing() {
        let steps = vec![
            StepPlan {
                id: "start".into(),
                kind: Kind::Auto,
                here: true,
                focus_held: false,
                status: Status::Active(vec![Reason::Always(START_UP.into())]),
                streak: (5, 5),
                last_pass: Some(NOW),
                runs: true,
            },
            StepPlan {
                id: "look".into(),
                kind: Kind::Manual,
                here: true,
                focus_held: false,
                status: Status::NotDue {
                    next_due: NOW + 3 * DAY,
                },
                streak: (6, 4),
                last_pass: Some(NOW - 4 * DAY),
                runs: false,
            },
        ];
        let plan = CheckPlan {
            check: "smoke".into(),
            platform: "windows".into(),
            runs: 6,
            steps,
            all: false,
        };
        assert!(!plan.selected());
        assert!(!plan.runs("look"));
        let listing = plan.listing();
        assert!(listing.contains("- look"), "{listing}");
        assert!(listing.contains(&format!("regression: next due {}", date(NOW + 3 * DAY))));
        assert!(listing.contains("nothing to run"), "{listing}");
        let all = CheckPlan { all: true, ..plan };
        assert!(all.selected() && all.runs("look"));
    }

    /// A scratch git repository with a check list and two source files, committed three times.
    fn scratch_repo() -> Option<(PathBuf, Vec<String>)> {
        let dir = std::env::temp_dir().join(format!(
            "termpaper-harness-test-regression-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("harness/checks")).ok()?;
        std::fs::create_dir_all(dir.join("src")).ok()?;
        let run = |args: &[&str]| {
            git(
                &dir,
                &[&["-c", "user.name=t", "-c", "user.email=t@t"], args].concat(),
            )
        };
        run(&["init", "-q"])?;
        let list = serde_json::json!({
            "name": "smoke", "title": "Smoke", "watches": ["src/tab-*.ts"], "dependsOn": ["app-shell"],
            "steps": [
                { "id": "start", "title": "T", "text": "x", "kind": "auto", "run": [{ "method": "app.info" }] },
                { "id": "echo", "title": "T", "text": "x", "kind": "auto", "run": [{ "method": "app.info" }] },
                { "id": "look", "title": "T", "text": "x", "kind": "manual" },
            ]
        });
        std::fs::write(
            dir.join("harness/checks/smoke.json"),
            serde_json::to_string_pretty(&list).ok()?,
        )
        .ok()?;
        let mut commits = Vec::new();
        for n in 0..3 {
            std::fs::write(dir.join("src/tab-look.ts"), "// look\n").ok()?;
            std::fs::write(dir.join("src/main.ts"), "// main\n").ok()?;
            std::fs::write(dir.join(format!("notes-{n}.txt")), "n\n").ok()?;
            run(&["add", "-A"])?;
            run(&["commit", "-q", "-m", "c"])?;
            commits.push(run(&["rev-parse", "HEAD"])?.trim().to_string());
        }
        Some((dir, commits))
    }

    #[test]
    fn a_plan_follows_what_changed_in_git_since_the_last_pass() {
        let Some((dir, commits)) = scratch_repo() else {
            eprintln!("no git here: skipped");
            return;
        };
        let path = dir.join("harness/checks/smoke.json");
        let check = CheckList::load(&path).unwrap();
        // Five passes of every step over the three commits, the last a day ago.
        let history: Vec<Run> = (0..5)
            .map(|i| Run {
                platform: "windows".into(),
                check: "smoke".into(),
                stamp: format!("s{i}"),
                time: NOW - (5 - i) * DAY,
                commit: Some(commits[(i as usize).min(2)].clone()),
                verdicts: ["start", "echo", "look"]
                    .iter()
                    .map(|s| (s.to_string(), true))
                    .collect(),
                ..Run::default()
            })
            .collect();
        let mut ctx = Context {
            history,
            repo: Some(Repo::new(dir.clone())),
            now: NOW,
        };
        let status = |ctx: &mut Context, id: &str| {
            plan(ctx, &check, &path, "windows", false, false, false)
                .step(id)
                .unwrap()
                .status
                .clone()
        };
        // Nothing changed: stable, and not due; the check has nothing to run.
        let quiet = plan(&mut ctx, &check, &path, "windows", false, false, false);
        assert!(matches!(
            quiet.step("look").unwrap().status,
            Status::NotDue { .. }
        ));
        assert!(!quiet.selected(), "{}", quiet.listing());
        // A file outside what it watches: still nothing.
        std::fs::write(dir.join("notes-0.txt"), "changed\n").unwrap();
        ctx.repo = Some(Repo::new(dir.clone()));
        assert!(matches!(status(&mut ctx, "look"), Status::NotDue { .. }));
        // A broad shared path (app-shell's src/main.ts): the automatic steps, not the manual one.
        std::fs::write(dir.join("src/main.ts"), "// main, changed\n").unwrap();
        ctx.repo = Some(Repo::new(dir.clone()));
        assert!(matches!(
            status(&mut ctx, "echo"),
            Status::Active(r) if matches!(&r[..], [Reason::Shared { group, .. }] if group == "app-shell")
        ));
        assert!(matches!(status(&mut ctx, "look"), Status::NotDue { .. }));
        // A watched path: every step.
        std::fs::write(dir.join("src/tab-look.ts"), "// look, changed\n").unwrap();
        ctx.repo = Some(Repo::new(dir.clone()));
        let look = status(&mut ctx, "look");
        assert!(
            matches!(&look, Status::Active(r) if r.iter().any(|r| matches!(r, Reason::Changed { paths, .. } if paths == &["src/tab-look.ts"]))),
            "{look:?}"
        );
        // Its entry edited (a new step's text): edited; a watches-only change is not.
        let mut list: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        list["watches"] = serde_json::json!(["src/other-*.ts"]);
        std::fs::write(&path, list.to_string()).unwrap();
        std::fs::write(dir.join("src/tab-look.ts"), "// look\n").unwrap();
        ctx.repo = Some(Repo::new(dir.clone()));
        assert!(matches!(status(&mut ctx, "look"), Status::NotDue { .. }));
        list["steps"][2]["text"] = serde_json::json!("look again");
        std::fs::write(&path, list.to_string()).unwrap();
        ctx.repo = Some(Repo::new(dir.clone()));
        assert!(matches!(
            status(&mut ctx, "look"),
            Status::Active(r) if matches!(&r[..], [Reason::Edited { .. }])
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
