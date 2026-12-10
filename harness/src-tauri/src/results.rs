//! A run's results folder (`harness-results/<platform>/<check>/<stamp>/`): `log.jsonl`, a line per event
//! (each step, its commands and their results, each answer, Termpaper's log lines and windows), the
//! captures in `shots/`, Termpaper's own log copied at the end, and `summary.md`, written again after
//! each answer so a run cut short still has one. A manual step left out by `--manual` is "not rechecked"
//! there, counted apart.

use serde::Serialize;
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// The most of a command's result kept in the log; the rest is cut, saying so.
pub const RESULT_LIMIT: usize = 20_000;

/// A time as `YYYY-MM-DDTHH:MM:SS.mmmZ` (UTC).
pub fn timestamp(time: SystemTime) -> String {
    let t = time::OffsetDateTime::from(time);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second(),
        t.millisecond()
    )
}

/// A run's folder name: `YYYYMMDD-HHMMSSZ` (UTC), which sorts in time order.
pub fn stamp(time: SystemTime) -> String {
    let t = time::OffsetDateTime::from(time);
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

/// `value`, as it goes in the log: a capture's PNG is left out (it is in shots/), and a long text cut.
pub fn loggable(value: &Value) -> Value {
    let mut value = value.clone();
    if let Some(png) = value.get_mut("png") {
        let len = png.as_str().map_or(0, str::len);
        *png = Value::String(format!("<{len} bytes of Base64, saved in shots/>"));
    }
    let text = value.to_string();
    if text.len() > RESULT_LIMIT {
        let mut end = RESULT_LIMIT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        return json!({ "cut": true, "length": text.len(), "start": &text[..end] });
    }
    value
}

/// A file name part made of `text`: letters, digits, `-` and `_`.
pub fn file_part(text: &str) -> String {
    let part: String = text
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    if part.is_empty() {
        "_".into()
    } else {
        part
    }
}

pub struct Results {
    dir: PathBuf,
    log: File,
    shots: u32,
}

impl Results {
    /// Makes the folder (which must not hold a run already) and opens its log.
    pub fn create(dir: &Path) -> Result<Results, String> {
        if dir.join("log.jsonl").exists() {
            return Err(format!("{} already holds a run", dir.display()));
        }
        std::fs::create_dir_all(dir.join("shots"))
            .map_err(|e| format!("{}: {e}", dir.display()))?;
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("log.jsonl"))
            .map_err(|e| format!("{}: {e}", dir.display()))?;
        Ok(Results {
            dir: dir.to_path_buf(),
            log,
            shots: 0,
        })
    }

    /// Opens a run's folder again, for its resume (resume.rs): its log appended to, its captures numbered on
    /// from the last.
    pub fn reopen(dir: &Path) -> Result<Results, String> {
        if !dir.join("log.jsonl").is_file() {
            return Err(format!("{} holds no run", dir.display()));
        }
        std::fs::create_dir_all(dir.join("shots"))
            .map_err(|e| format!("{}: {e}", dir.display()))?;
        let shots = std::fs::read_dir(dir.join("shots"))
            .map(|d| {
                d.flatten()
                    .filter_map(|e| {
                        e.file_name()
                            .to_string_lossy()
                            .split('-')
                            .next()?
                            .parse::<u32>()
                            .ok()
                    })
                    .max()
                    .unwrap_or(0)
            })
            .unwrap_or(0);
        let log = OpenOptions::new()
            .append(true)
            .open(dir.join("log.jsonl"))
            .map_err(|e| format!("{}: {e}", dir.display()))?;
        Ok(Results {
            dir: dir.to_path_buf(),
            log,
            shots,
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// One line of log.jsonl: the time, the event's type, and its fields.
    pub fn event(&mut self, kind: &str, fields: Value) {
        let mut line = json!({ "t": timestamp(SystemTime::now()), "type": kind });
        if let (Some(line), Value::Object(fields)) = (line.as_object_mut(), fields) {
            for (k, v) in fields {
                line.insert(k, v);
            }
        }
        let _ = writeln!(self.log, "{line}");
        let _ = self.log.flush();
    }

    /// Saves a capture of `window` for `step` as shots/<n>-<step>-<window>.png; its path in the folder.
    pub fn shot(&mut self, step: &str, window: &str, png: &[u8]) -> Result<String, String> {
        self.shots += 1;
        let name = format!(
            "shots/{:03}-{}-{}.png",
            self.shots,
            file_part(step),
            file_part(window)
        );
        std::fs::write(self.dir.join(&name), png).map_err(|e| format!("{name}: {e}"))?;
        Ok(name)
    }

    /// Writes `name` in the folder.
    pub fn write(&self, name: &str, text: &str) -> Result<(), String> {
        std::fs::write(self.dir.join(name), text).map_err(|e| format!("{name}: {e}"))
    }

    /// Writes `bytes` in the folder as `name`.
    pub fn write_bytes(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        std::fs::write(self.dir.join(name), bytes).map_err(|e| format!("{name}: {e}"))
    }

    /// Copies `from` into the folder as `name`.
    pub fn copy(&self, from: &Path, name: &str) -> Result<(), String> {
        std::fs::copy(from, self.dir.join(name))
            .map(|_| ())
            .map_err(|e| format!("{}: {e}", from.display()))
    }
}

/// What the user said of a step.
#[derive(Clone, Debug, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    /// pass, fail or skip.
    pub verdict: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl Answer {
    pub fn check(&self) -> Result<(), String> {
        if matches!(self.verdict.as_str(), "pass" | "fail" | "skip") {
            Ok(())
        } else {
            Err(format!("no verdict {}", self.verdict))
        }
    }
}

/// One step as the summary shows it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StepLine {
    pub id: String,
    pub title: String,
    pub kind: String,
    /// The automatic checks' outcome, for an auto step that ran: passed, of all.
    pub checks: Option<(usize, usize)>,
    /// The commands that failed, with why.
    pub failures: Vec<String>,
    /// The runs before the last, in order: each one's checks and failures.
    pub earlier: Vec<((usize, usize), Vec<String>)>,
    pub shots: Vec<String>,
    pub answer: Option<Answer>,
    /// Not on this platform.
    pub skipped_here: bool,
    /// For the release tests only (the step's "release"), and this run is not one (no --release).
    pub release_only: bool,
    /// Takes the focus from the user's desktop (the step's "takesFocus"), and this run does not allow it (no
    /// --allow-focus): not run, neither passed nor failed.
    pub focus_only: bool,
    /// A manual step in a run of the automatic steps only (--auto-only): not run, neither passed nor failed.
    pub not_run: bool,
    /// A manual step a run's `--manual` filter leaves out: not asked, neither passed nor failed.
    pub not_rechecked: bool,
    /// A manual step the regression schedule does not take in this run: stable, and not due.
    pub not_due: bool,
    /// What the regression schedule says of the step (regression.rs): active and why, due, or not due.
    pub regression: Option<String>,
}

impl StepLine {
    /// Whether the run asks the step: on this platform, and not left out by --release, --allow-focus,
    /// --auto-only, --manual or the regression schedule.
    pub fn asked(&self) -> bool {
        !self.skipped_here
            && !self.release_only
            && !self.focus_only
            && !self.not_run
            && !self.not_rechecked
            && !self.not_due
    }
}

/// What the summary says of a step that takes the focus, in a run that does not allow it.
pub const TAKES_FOCUS: &str = "takes the focus: run with --allow-focus";

/// What the summary says of a manual step in an --auto-only run.
pub const NOT_RUN: &str = "manual: not run (--auto-only)";

/// What the summary says of a manual step a `--manual` run leaves out.
pub const NOT_RECHECKED: &str = "not rechecked";

/// What the summary says of a manual step the regression schedule leaves out.
pub const NOT_DUE: &str = "regression: not due";

/// The summary header's line for a `--manual` filter: "cursor-look only", "look, cursor-look only".
pub fn manual_header(ids: &[String]) -> String {
    format!("{} only", ids.join(", "))
}

fn cell(text: &str) -> String {
    text.replace('|', "\\|").replace(['\r', '\n'], " ")
}

/// The run's summary.md.
pub fn summary(title: &str, header: &[(&str, String)], steps: &[StepLine]) -> String {
    let here: Vec<&StepLine> = steps.iter().filter(|s| s.asked()).collect();
    let release = steps.iter().filter(|s| s.release_only).count();
    let focus = steps
        .iter()
        .filter(|s| s.focus_only && !s.skipped_here && !s.release_only)
        .count();
    let elsewhere = steps.iter().filter(|s| s.skipped_here).count();
    let not_run = steps
        .iter()
        .filter(|s| s.not_run && !s.skipped_here && !s.release_only && !s.focus_only)
        .count();
    let not_rechecked = steps
        .iter()
        .filter(|s| {
            s.not_rechecked && !s.not_run && !s.skipped_here && !s.release_only && !s.focus_only
        })
        .count();
    let not_due = steps
        .iter()
        .filter(|s| {
            s.not_due
                && !s.not_rechecked
                && !s.not_run
                && !s.skipped_here
                && !s.release_only
                && !s.focus_only
        })
        .count();
    let apart: Vec<String> = [
        (not_run, NOT_RUN.to_string()),
        (not_rechecked, format!("manual: {NOT_RECHECKED} (--manual)")),
        (not_due, NOT_DUE.to_string()),
        (elsewhere, "not on this platform".into()),
        (release, "for the release tests only: --release".into()),
        (focus, TAKES_FOCUS.into()),
    ]
    .into_iter()
    .filter(|(n, _)| *n > 0)
    .map(|(n, what)| format!("{n} {what}"))
    .collect();
    let count = |verdict: &str| {
        here.iter()
            .filter(|s| s.answer.as_ref().is_some_and(|a| a.verdict == verdict))
            .count()
    };
    let open = here.iter().filter(|s| s.answer.is_none()).count();
    let mut out = format!("# {title}\n\n");
    for (name, value) in header {
        out.push_str(&format!("- **{name}:** {value}\n"));
    }
    out.push_str(&format!(
        "- **Result:** {} passed, {} failed, {} skipped, {} not answered, of {}{}\n\n",
        count("pass"),
        count("fail"),
        count("skip"),
        open,
        here.len(),
        if apart.is_empty() {
            String::new()
        } else {
            format!(" ({})", apart.join(", "))
        }
    ));
    out.push_str("| # | Step | Kind | Verdict | Auto checks | Answer | Note | Shots |\n");
    out.push_str("|---|---|---|---|---|---|---|---|\n");
    for (i, s) in steps.iter().enumerate() {
        let verdict = if s.skipped_here {
            "not here".to_string()
        } else if s.release_only {
            "release tests only".to_string()
        } else if s.focus_only {
            TAKES_FOCUS.to_string()
        } else if s.not_run {
            NOT_RUN.to_string()
        } else if s.not_rechecked {
            NOT_RECHECKED.to_string()
        } else if s.not_due {
            NOT_DUE.to_string()
        } else {
            s.answer
                .as_ref()
                .map_or("-".to_string(), |a| a.verdict.clone())
        };
        let mut checks = s
            .checks
            .map_or("-".to_string(), |(ok, all)| format!("{ok}/{all}"));
        if !s.earlier.is_empty() {
            let runs: Vec<String> = s
                .earlier
                .iter()
                .enumerate()
                .map(|(i, ((ok, all), _))| format!("run {}: {ok}/{all}", i + 1))
                .collect();
            checks.push_str(&format!(
                " (run {}; {})",
                s.earlier.len() + 1,
                runs.join("; ")
            ));
        }
        let answer = s
            .answer
            .as_ref()
            .and_then(|a| a.choice.clone().or_else(|| a.text.clone()))
            .unwrap_or_default();
        let note = s
            .answer
            .as_ref()
            .and_then(|a| a.note.clone())
            .unwrap_or_default();
        out.push_str(&format!(
            "| {} | {} ({}) | {} | {} | {} | {} | {} | {} |\n",
            i + 1,
            cell(&s.title),
            s.id,
            s.kind,
            verdict,
            checks,
            cell(&answer),
            cell(&note),
            s.shots.join(", ")
        ));
    }
    let planned: Vec<&StepLine> = steps.iter().filter(|s| s.regression.is_some()).collect();
    if !planned.is_empty() {
        out.push_str(
            "
## Regression schedule

",
        );
        for s in planned {
            out.push_str(&format!(
                "- {}: {}
",
                s.id,
                cell(s.regression.as_deref().unwrap_or_default())
            ));
        }
    }
    let failing: Vec<&StepLine> = steps
        .iter()
        .filter(|s| !s.failures.is_empty() || s.earlier.iter().any(|(_, f)| !f.is_empty()))
        .collect();
    if !failing.is_empty() {
        out.push_str("\n## Commands that failed\n\n");
        for s in failing {
            // Every run of the step, the earlier ones by number.
            let runs = s.earlier.len() + 1;
            let all = s
                .earlier
                .iter()
                .map(|(_, f)| f)
                .chain(std::iter::once(&s.failures))
                .enumerate();
            for (i, failures) in all {
                for f in failures {
                    let which = if runs > 1 {
                        format!(" (run {})", i + 1)
                    } else {
                        String::new()
                    };
                    out.push_str(&format!("- {}{which}: {}\n", s.id, cell(f)));
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "termpaper-harness-test-{name}-{}-{}",
            std::process::id(),
            stamp(SystemTime::now())
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn times_are_utc_and_sortable() {
        let t = SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(1_762_628_405_123);
        assert_eq!(timestamp(t), "2025-11-08T19:00:05.123Z");
        assert_eq!(stamp(t), "20251108-190005Z");
    }

    #[test]
    fn a_capture_is_left_out_of_the_log_and_a_long_result_cut() {
        assert_eq!(
            loggable(&json!({ "png": "abcd", "width": 9 })),
            json!({ "png": "<4 bytes of Base64, saved in shots/>", "width": 9 })
        );
        let long = loggable(&json!({ "text": "é".repeat(RESULT_LIMIT) }));
        assert_eq!(long["cut"], json!(true));
        assert!(long["start"].as_str().unwrap().len() <= RESULT_LIMIT);
        assert_eq!(loggable(&json!([1, 2])), json!([1, 2]));
    }

    #[test]
    fn file_parts_are_plain() {
        assert_eq!(file_part("termpaper-17/../x"), "termpaper-17____x");
        assert_eq!(file_part(""), "_");
    }

    #[test]
    fn the_folder_gets_the_log_lines_shots_and_files() {
        let dir = scratch("folder");
        let mut results = Results::create(&dir).unwrap();
        results.event("step.start", json!({ "step": "echo" }));
        results.event("answer", json!({ "step": "echo", "verdict": "pass" }));
        assert_eq!(
            results.shot("echo", "main", b"png").unwrap(),
            "shots/001-echo-main.png"
        );
        assert_eq!(
            results.shot("echo", "termpaper-1", b"png").unwrap(),
            "shots/002-echo-termpaper-1.png"
        );
        results.write("summary.md", "# x\n").unwrap();
        let lines: Vec<Value> = std::fs::read_to_string(dir.join("log.jsonl"))
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["type"], "step.start");
        assert_eq!(lines[1]["verdict"], "pass");
        assert!(lines[0]["t"].as_str().unwrap().ends_with('Z'));
        assert_eq!(
            std::fs::read(dir.join("shots/001-echo-main.png")).unwrap(),
            b"png"
        );
        // A folder that holds a run is never written over.
        assert!(Results::create(&dir).is_err());
        drop(results);
        // Opened again for a resume: the log goes on, and so do the captures' numbers.
        let mut again = Results::reopen(&dir).unwrap();
        again.event("run.resume", json!({}));
        assert_eq!(
            again.shot("look", "main", b"png").unwrap(),
            "shots/003-look-main.png"
        );
        let text = std::fs::read_to_string(dir.join("log.jsonl")).unwrap();
        assert_eq!(text.lines().count(), 3);
        assert!(text.lines().last().unwrap().contains("\"run.resume\""));
        assert!(Results::reopen(&dir.join("nothing")).is_err());
        drop(again);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_summary_counts_verdicts_and_lists_failures() {
        let answer = |verdict: &str| Answer {
            verdict: verdict.into(),
            choice: Some("Looks right".into()),
            text: None,
            note: Some("a|b".into()),
        };
        let steps = vec![
            StepLine {
                id: "echo".into(),
                title: "Echo".into(),
                kind: "auto".into(),
                checks: Some((1, 2)),
                failures: vec!["pane.waitFor: timed out".into()],
                shots: vec!["shots/001-echo-main.png".into()],
                answer: Some(answer("fail")),
                skipped_here: false,
                release_only: false,
                focus_only: false,
                not_run: false,
                not_rechecked: false,
                not_due: false,
                regression: None,
                earlier: Vec::new(),
            },
            StepLine {
                id: "look".into(),
                title: "Look".into(),
                kind: "manual".into(),
                answer: Some(answer("pass")),
                ..StepLine::default()
            },
            StepLine {
                id: "later".into(),
                title: "Later".into(),
                kind: "manual".into(),
                ..StepLine::default()
            },
            StepLine {
                id: "mac-only".into(),
                title: "Mac".into(),
                kind: "manual".into(),
                skipped_here: true,
                ..StepLine::default()
            },
        ];
        let mut steps = steps;
        steps[1].earlier = vec![((1, 2), vec!["window.close: not connected".into()])];
        steps[1].checks = Some((2, 2));
        let text = summary("Smoke: windows", &[("Platform", "windows".into())], &steps);
        assert!(
            text.contains("| 2 | Look (look) | manual | pass | 2/2 (run 2; run 1: 1/2) |"),
            "{text}"
        );
        assert!(
            text.contains("- look (run 1): window.close: not connected"),
            "{text}"
        );
        assert!(text.starts_with("# Smoke: windows\n"));
        assert!(text.contains("- **Platform:** windows"));
        assert!(text.contains(
            "1 passed, 1 failed, 0 skipped, 1 not answered, of 3 (1 not on this platform)"
        ));
        assert!(text.contains(
            "| 1 | Echo (echo) | auto | fail | 1/2 | Looks right | a\\|b | shots/001-echo-main.png |"
        ));
        assert!(text.contains("| 4 | Mac (mac-only) | manual | not here |"));
        assert!(text.contains("- echo: pane.waitFor: timed out"));
    }

    #[test]
    fn a_step_that_takes_the_focus_is_counted_apart_unrun() {
        let steps = vec![
            StepLine {
                id: "echo".into(),
                title: "Echo".into(),
                kind: "auto".into(),
                checks: Some((1, 1)),
                answer: Some(Answer {
                    verdict: "pass".into(),
                    choice: None,
                    text: None,
                    note: None,
                }),
                ..StepLine::default()
            },
            StepLine {
                id: "cover".into(),
                title: "Cover".into(),
                kind: "auto".into(),
                focus_only: true,
                ..StepLine::default()
            },
        ];
        let text = summary("Full screen: macos", &[], &steps);
        assert!(
            text.contains(
                "1 passed, 0 failed, 0 skipped, 0 not answered, of 1 (1 takes the focus: run with --allow-focus)"
            ),
            "{text}"
        );
        assert!(
            text.contains("| 2 | Cover (cover) | auto | takes the focus: run with --allow-focus |"),
            "{text}"
        );
    }

    #[test]
    fn an_auto_only_run_counts_its_manual_steps_apart() {
        let steps = vec![
            StepLine {
                id: "echo".into(),
                title: "Echo".into(),
                kind: "auto".into(),
                checks: Some((1, 1)),
                answer: Some(Answer {
                    verdict: "pass".into(),
                    choice: None,
                    text: None,
                    note: None,
                }),
                ..StepLine::default()
            },
            StepLine {
                id: "look".into(),
                title: "Look".into(),
                kind: "manual".into(),
                not_run: true,
                ..StepLine::default()
            },
            StepLine {
                id: "mac-only".into(),
                title: "Mac".into(),
                kind: "manual".into(),
                skipped_here: true,
                not_run: true,
                ..StepLine::default()
            },
        ];
        let text = summary("Smoke: windows", &[], &steps);
        assert!(
            text.contains(
                "1 passed, 0 failed, 0 skipped, 0 not answered, of 1 (1 manual: not run (--auto-only), 1 not on this platform)"
            ),
            "{text}"
        );
        assert!(
            text.contains("| 2 | Look (look) | manual | manual: not run (--auto-only) |"),
            "{text}"
        );
        assert!(text.contains("| 3 | Mac (mac-only) | manual | not here |"));
    }

    #[test]
    fn a_manual_filter_counts_the_steps_it_leaves_out_apart() {
        let pass = Some(Answer {
            verdict: "pass".into(),
            choice: None,
            text: None,
            note: None,
        });
        let steps = vec![
            StepLine {
                id: "echo".into(),
                title: "Echo".into(),
                kind: "auto".into(),
                checks: Some((1, 1)),
                answer: pass.clone(),
                ..StepLine::default()
            },
            StepLine {
                id: "cursor-look".into(),
                title: "Cursor".into(),
                kind: "manual".into(),
                answer: pass,
                ..StepLine::default()
            },
            StepLine {
                id: "tabs-look".into(),
                title: "Tabs".into(),
                kind: "manual".into(),
                not_rechecked: true,
                ..StepLine::default()
            },
            StepLine {
                id: "mac-only".into(),
                title: "Mac".into(),
                kind: "manual".into(),
                skipped_here: true,
                not_rechecked: true,
                ..StepLine::default()
            },
        ];
        let header = [("Manual", manual_header(&["cursor-look".into()]))];
        let text = summary("UI design: windows", &header, &steps);
        assert!(text.contains("- **Manual:** cursor-look only\n"), "{text}");
        // Neither a failure nor unanswered: counted apart, as a step not here is.
        assert!(
            text.contains(
                "2 passed, 0 failed, 0 skipped, 0 not answered, of 2 (1 manual: not rechecked (--manual), 1 not on this platform)"
            ),
            "{text}"
        );
        assert!(
            text.contains("| 3 | Tabs (tabs-look) | manual | not rechecked |"),
            "{text}"
        );
        assert!(text.contains("| 4 | Mac (mac-only) | manual | not here |"));
        assert_eq!(
            manual_header(&["look".into(), "cursor-look".into()]),
            "look, cursor-look only"
        );
    }

    #[test]
    fn the_regression_schedule_is_in_the_summary() {
        let steps = vec![
            StepLine {
                id: "echo".into(),
                title: "Echo".into(),
                kind: "auto".into(),
                checks: Some((1, 1)),
                answer: Some(Answer {
                    verdict: "pass".into(),
                    choice: None,
                    text: None,
                    note: None,
                }),
                regression: Some("active: changed code since abc1234: src/a.ts".into()),
                ..StepLine::default()
            },
            StepLine {
                id: "look".into(),
                title: "Look".into(),
                kind: "manual".into(),
                not_due: true,
                regression: Some("regression: next due 2026-12-03".into()),
                ..StepLine::default()
            },
        ];
        let text = summary("Smoke: windows", &[], &steps);
        assert!(
            text.contains(
                "1 passed, 0 failed, 0 skipped, 0 not answered, of 1 (1 regression: not due)"
            ),
            "{text}"
        );
        assert!(
            text.contains("| 2 | Look (look) | manual | regression: not due |"),
            "{text}"
        );
        assert!(
            text.contains(
                "## Regression schedule

- echo: active: changed code since abc1234: src/a.ts
- look: regression: next due 2026-12-03
"
            ),
            "{text}"
        );
    }

    #[test]
    fn only_the_three_verdicts_are_taken() {
        for v in ["pass", "fail", "skip"] {
            assert!(Answer {
                verdict: v.into(),
                choice: None,
                text: None,
                note: None
            }
            .check()
            .is_ok());
        }
        assert!(Answer {
            verdict: "maybe".into(),
            choice: None,
            text: None,
            note: None
        }
        .check()
        .is_err());
    }
}
