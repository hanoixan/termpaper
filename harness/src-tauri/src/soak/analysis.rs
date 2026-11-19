//! The soak test's analysis (reference/designs/soak-test.md): what the samples so far say, as findings
//! with their evidence and a verdict, and the report (report.md) that shows them. A run fails on a crash, a
//! hang, a setup that did not finish, steady growth after the warm-up (memory, in all or in one long-lived
//! process; processes; handles or open files; threads), Termpaper's CPU high while its windows are idle, or
//! a window's loop failing most of its cycles. Before the warm-up has passed, and for its first half hour
//! after, the trends are provisional: shown, and a warning at most.

use super::sample::{Proc, Renderer, Sample, ROLES};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

/// What makes a trend pathological; the report lists them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Thresholds {
    /// Minutes from the start not used for the trends: the caches filling, window 3's scrollback filling.
    pub warmup_min: f64,
    /// The least time after the warm-up that a trend needs to be more than provisional.
    pub min_trend_min: f64,
    /// All Termpaper's private memory: fails growing faster than this (MB an hour) and `mem_pct_per_h`
    /// of its median, by `mem_min_growth_mb` or more over the trend.
    pub mem_mb_per_h: f64,
    pub mem_pct_per_h: f64,
    pub mem_min_growth_mb: f64,
    /// One process alive the whole trend: fails growing faster than this, by this much.
    pub proc_mb_per_h: f64,
    pub proc_min_growth_mb: f64,
    /// The number of processes.
    pub procs_per_h: f64,
    pub procs_min_growth: f64,
    /// Handles (Windows) or open files (Linux, macOS), all processes.
    pub handles_per_h: f64,
    pub handles_min_growth: f64,
    pub threads_per_h: f64,
    pub threads_min_growth: f64,
    /// Termpaper's CPU (all its processes, percent of one core) while every window's loop is parked.
    pub idle_cpu_pct: f64,
    /// A window's loop fails when more than this share of its cycles failed (with `loop_min_cycles` run).
    pub loop_failure_rate: f64,
    pub loop_min_cycles: u64,
    /// termpaper.log's growth that is warned of (MB a day), over the moves aside (at 1 MB, as it runs).
    pub log_mb_per_day: f64,
    /// Each window's renderer (renderer.health): its counts must level off. WebGL contexts held (a window
    /// holds 12 at most), pages running (canvas pages, and every live page), texture definitions, and the
    /// MB of the glyph atlas. The canvases held (live, and frozen stills in the scrollback) and the blobs
    /// are let go only when a budget needs room (RFC 3.8: 512 MB of stills, 1 GB of blobs a window), so
    /// they climb by design until then: each must stay within its budget.
    pub renderer_contexts_per_h: f64,
    pub renderer_contexts_min_growth: f64,
    pub renderer_pages_per_h: f64,
    pub renderer_pages_min_growth: f64,
    pub renderer_textures_per_h: f64,
    pub renderer_textures_min_growth: f64,
    pub renderer_mb_per_h: f64,
    pub renderer_min_growth_mb: f64,
    /// WebGL contexts lost in a window over the trend: past this fails; any warns.
    pub context_losses_max: f64,
    /// A window's canvases held, and its blobs (MB): past these fails (Termpaper's WINDOW_FROZEN_BYTES and
    /// WINDOW_BLOB_BUDGET, src/protocol/limits.ts; live canvases count too, so a little slack).
    pub renderer_canvas_budget_mb: f64,
    pub renderer_blob_budget_mb: f64,
}

impl Default for Thresholds {
    fn default() -> Self {
        Thresholds {
            warmup_min: 60.0,
            min_trend_min: 30.0,
            mem_mb_per_h: 10.0,
            mem_pct_per_h: 1.0,
            mem_min_growth_mb: 30.0,
            proc_mb_per_h: 5.0,
            proc_min_growth_mb: 20.0,
            procs_per_h: 0.5,
            procs_min_growth: 2.0,
            handles_per_h: 100.0,
            handles_min_growth: 300.0,
            threads_per_h: 20.0,
            threads_min_growth: 60.0,
            idle_cpu_pct: 10.0,
            loop_failure_rate: 0.5,
            loop_min_cycles: 10,
            log_mb_per_day: 20.0,
            renderer_contexts_per_h: 1.0,
            renderer_contexts_min_growth: 4.0,
            renderer_pages_per_h: 2.0,
            renderer_pages_min_growth: 8.0,
            renderer_textures_per_h: 20.0,
            renderer_textures_min_growth: 60.0,
            renderer_mb_per_h: 10.0,
            renderer_min_growth_mb: 40.0,
            context_losses_max: 3.0,
            renderer_canvas_budget_mb: 576.0,
            renderer_blob_budget_mb: 1024.0,
        }
    }
}

/// An error a loop met, counted by its kind (its text, numbers aside).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorCount {
    pub message: String,
    pub count: u64,
    pub first_min: f64,
    pub last_min: f64,
}

/// A window's loop, as the run tells it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopInfo {
    pub id: String,
    pub title: String,
    /// Its window's label.
    pub window: String,
    pub ok: u64,
    pub failed: u64,
    /// Its cycles' mean length (seconds), and the last's.
    pub mean_cycle_s: Option<f64>,
    pub last_cycle_s: Option<f64>,
    pub errors: Vec<ErrorCount>,
}

/// The run, as soak-run.json keeps it: written with each report.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunInfo {
    pub title: String,
    pub platform: String,
    pub os: String,
    /// When it started (UTC).
    pub started: String,
    pub planned_min: f64,
    pub sample_min: f64,
    /// running, finished (its time was up), stopped (early, by the user), crashed, hung, focused (a window
    /// of the run took the focus: macOS's watch), or failed (its setup did not finish).
    pub state: String,
    pub ended: Option<String>,
    pub end_min: Option<f64>,
    /// What ended it, when not its time: the crash, the hang, the stop, the setup's failure.
    pub reason: Option<String>,
    pub termpaper: String,
    pub shell: String,
    pub fullscreen: Option<String>,
    pub loops: Vec<LoopInfo>,
    pub notes: Vec<String>,
    /// macOS: the times an app of the run came to the front by the user's hand (warnings).
    pub front: Vec<String>,
    pub thresholds: Thresholds,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Fail,
    Warn,
    Info,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Finding {
    pub severity: Severity,
    pub what: String,
    pub evidence: String,
}

/// A series' trend over the samples it is read from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trend {
    pub series: String,
    pub unit: String,
    pub samples: usize,
    /// The median of the first three values, and of the last three.
    pub first: f64,
    pub last: f64,
    /// Theil-Sen: the median of every pair's slope, per hour; the growth it makes over the trend.
    pub per_hour: f64,
    pub growth: f64,
    pub limit_per_hour: f64,
    pub min_growth: f64,
    /// Past its limits: rising faster, by more, and higher in the trend's second half than its first.
    pub over: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub passed: bool,
    /// The trends are not yet past the warm-up and its first half hour: they warn at most.
    pub provisional: bool,
    pub findings: Vec<Finding>,
    pub trends: Vec<Trend>,
    /// The minutes the trends are read over.
    pub trend_from_min: Option<f64>,
    pub trend_to_min: Option<f64>,
}

fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(|a, b| a.total_cmp(b));
    let n = values.len();
    if n % 2 == 1 {
        values[n / 2]
    } else {
        (values[n / 2 - 1] + values[n / 2]) / 2.0
    }
}

/// The Theil-Sen slope of (x, y): the median of the slopes of every pair, robust to a few spikes.
pub fn theil_sen(points: &[(f64, f64)]) -> f64 {
    let mut slopes = Vec::new();
    for (i, a) in points.iter().enumerate() {
        for b in &points[i + 1..] {
            let dx = b.0 - a.0;
            if dx.abs() > 1e-9 {
                slopes.push((b.1 - a.1) / dx);
            }
        }
    }
    median(&mut slopes)
}

/// termpaper.log's bytes written by each sample's time (MB), from its sizes: a size smaller than the one
/// before is a log moved aside, the new file's bytes all written since.
fn log_written(sizes: impl Iterator<Item = (f64, u64)>) -> Vec<(f64, f64)> {
    let mut total = 0u64;
    let mut last: Option<u64> = None;
    sizes
        .map(|(h, b)| {
            total += match last {
                Some(l) if b >= l => b - l,
                Some(_) => b,
                None => 0,
            };
            last = Some(b);
            (h, total as f64 / 1048576.0)
        })
        .collect()
}

/// A series' trend, `points` in (hours, value); `relative` adds a share of the median to the limit.
fn trend(
    series: &str,
    unit: &str,
    points: &[(f64, f64)],
    limit: f64,
    relative_pct: f64,
    min_growth: f64,
) -> Option<Trend> {
    if points.len() < 3 {
        return None;
    }
    let per_hour = theil_sen(points);
    let span = points.last()?.0 - points.first()?.0;
    let values: Vec<f64> = points.iter().map(|p| p.1).collect();
    // The first and last three, fewer in a short series so that they differ.
    let k = (values.len() / 3).clamp(1, 3);
    let first = median(&mut values[..k].to_vec());
    let last = median(&mut values[values.len() - k..].to_vec());
    // Steady: higher in each third than in the one before, by a share of the least growth each time. A
    // single step (a pool grown once) rises across one boundary only.
    let third = (values.len() / 3).max(1);
    let m1 = median(&mut values[..third].to_vec());
    let m2 = median(&mut values[third..values.len() - third].to_vec());
    let m3 = median(&mut values[values.len() - third..].to_vec());
    let step = (min_growth / 4.0).max(f64::EPSILON);
    let rises = m2 - m1 >= step && m3 - m2 >= step;
    let limit_per_hour = limit.max(median(&mut values.clone()) * relative_pct / 100.0);
    let growth = per_hour * span;
    Some(Trend {
        series: series.into(),
        unit: unit.into(),
        samples: points.len(),
        first,
        last,
        per_hour,
        growth,
        limit_per_hour,
        min_growth,
        over: per_hour > limit_per_hour && growth >= min_growth && rises,
    })
}

fn r1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// Hours and minutes, as 3:05.
pub fn hm(minutes: f64) -> String {
    let m = minutes.max(0.0).round() as u64;
    format!("{}:{:02}", m / 60, m % 60)
}

/// The samples a trend is read from: the loops' own (not the baseline before them, nor a crash's
/// evidence), and of those the ones with every loop parked, which all see the same layout, when there are
/// three or more; a busy one is taken mid-cycle (more tabs, panes, a window open) and is only shown.
fn steady(samples: &[Sample]) -> Vec<&Sample> {
    let all: Vec<&Sample> = samples
        .iter()
        .filter(|s| s.kind == "interval" || s.kind == "final")
        .filter(|s| !s.procs.is_empty())
        .collect();
    let quiet: Vec<&Sample> = all.iter().copied().filter(|s| s.quiet).collect();
    if quiet.len() >= 3 {
        quiet
    } else {
        all
    }
}

/// A sample's web view processes by name, with how many of each: "msedgewebview2 x8".
/// Why a process's growth is a known residual, judged as a warning, not a failure: the engine's or the
/// driver's memory, which Termpaper neither holds nor can give back (reference/designs/soak-test.md, known
/// issues). WebKit's network processes (WebKitGTK's, the Mac's), the Mac's GPU process (memory it owns for
/// the pages), and on Linux Termpaper's own process, whose private memory holds the GL driver's and Mesa's
/// mappings: its malloc heap is judged apart, and fails ("Termpaper's malloc heap"). None for the rest.
pub fn known_residual(p: &Proc, os: &str) -> Option<&'static str> {
    if p.name.starts_with("WebKitNetworkPr") || p.name.ends_with("WebKit.Networking") {
        Some("WebKit's network process")
    } else if p.name.ends_with("WebKit.GPU") {
        Some("WebKit's GPU process, memory it owns for the pages")
    } else if os == "linux" && p.role == "main" {
        Some("Termpaper's own process outside malloc: the GL driver's and Mesa's mappings")
    } else {
        None
    }
}

/// Where the pages' growth is judged by the recycle bound (a warning, `bounded_pages`'s failures) rather than as
/// a trend: the Mac (the ruling of 2026-11-16) and Windows (after run 6: WebView2's renderers grew 10 to 20 MB
/// in half an hour and gave some back, while each page's JS heap after collection stayed at 7 to 10 MB and
/// its DOM at one document, 600 to 750 nodes and 260 to 350 listeners: Chromium's caches, not a leak).
/// Both recycle a page past 1024 MB. And WSL (the ruling after run 7: its WebKitGTK pages grew about
/// 110 MB/h net of the stills with every cycle passing, while perfbox's, native Linux, stayed flat), whose
/// pages are recycled past 768 MB. Native Linux judges its pages as a trend still.
pub fn pages_bounded(os: &str) -> bool {
    recycle_mb(os).is_some()
}

/// The page recycling threshold where the pages are judged by it (src-tauri/src/recycle.rs): the Mac and
/// Windows 1024 MB, WSL 768 MB (Linux's). Its hard ceiling is twice that.
fn recycle_mb(os: &str) -> Option<f64> {
    if os == "macos" || os == "windows" {
        Some(1024.0)
    } else if os.ends_with(", WSL") {
        Some(768.0)
    } else {
        None
    }
}

/// The most a page may stay past the threshold: a check (1 minute) and the gap between recycles
/// (30 minutes).
const RECYCLE_WITHIN_MIN: f64 = 31.0;

/// The page failures where the pages are judged by their recycle bound (the ruling of 2026-11-16, the
/// Mac's, since Windows' and WSL's too): a page process past the recycle threshold for
/// longer than a check and the gap (it was not recycled; a recycled page comes back in a new process), or
/// past the hard ceiling at all. None elsewhere. (A recycle that does not bring its window's panes back
/// fails that window's loop; a page deferred for a full-screen program or a live page is not told apart
/// here: the soak runs neither for half an hour.)
fn bounded_pages(samples: &[Sample], recycle_mb: Option<f64>) -> Vec<Finding> {
    let mut out = Vec::new();
    let Some(threshold) = recycle_mb else {
        return out;
    };
    let ceiling = 2.0 * threshold;
    let mut over_since: BTreeMap<u32, f64> = BTreeMap::new();
    let mut said: std::collections::BTreeSet<(u32, &str)> = Default::default();
    for s in samples {
        for p in s.procs.iter().filter(|p| web_content(p)) {
            let mb = p.private_mb.or(p.rss_mb).unwrap_or(0.0);
            if mb > ceiling && said.insert((p.pid, "ceiling")) {
                out.push(Finding {
                    severity: Severity::Fail,
                    what: format!(
                        "A page's process past the hard ceiling: {} {}",
                        p.name, p.pid
                    ),
                    evidence: format!(
                        "{} MB at {} (ceiling {ceiling} MB)",
                        r1(mb),
                        hm(s.elapsed_min)
                    ),
                });
            }
            if mb > threshold {
                let since = *over_since.entry(p.pid).or_insert(s.elapsed_min);
                if s.elapsed_min - since > RECYCLE_WITHIN_MIN && said.insert((p.pid, "kept")) {
                    out.push(Finding {
                        severity: Severity::Fail,
                        what: format!(
                            "A page's process past its recycle threshold was not recycled: {} {}",
                            p.name, p.pid
                        ),
                        evidence: format!(
                            "over {threshold} MB from {} to {} ({} MB)",
                            hm(since),
                            hm(s.elapsed_min),
                            r1(mb)
                        ),
                    });
                }
            } else {
                over_since.remove(&p.pid);
            }
        }
    }
    out
}

/// A process that runs a window's page: WebView2's renderer, WebKitGTK's web process, the Mac's WebContent.
fn web_content(p: &Proc) -> bool {
    p.role == "webview"
        && (p.kind.as_deref() == Some("renderer")
            || p.name.starts_with("WebKitWebProces")
            || p.name.contains("WebContent"))
}

pub fn web_views(s: &Sample) -> String {
    let mut names: BTreeMap<String, usize> = BTreeMap::new();
    for p in s.procs.iter().filter(|p| p.role == "webview") {
        let n = p.name.strip_suffix(".exe").unwrap_or(&p.name);
        let n = n.strip_prefix("com.apple.WebKit.").unwrap_or(n);
        *names.entry(n.to_string()).or_default() += 1;
    }
    if names.is_empty() {
        return "none".into();
    }
    names
        .iter()
        .map(|(n, c)| format!("{n} x{c}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The samples 30 minutes or more apart, ending at the last, over which loop `id` passed no cycle and failed
/// some: none when it passed one, or the run is not 30 minutes long.
fn stalled_passes<'a>(samples: &'a [Sample], id: &str) -> Option<(&'a Sample, &'a Sample)> {
    let with: Vec<&Sample> = samples
        .iter()
        .filter(|s| s.cycles.contains_key(id))
        .collect();
    let last = *with.last()?;
    let from = *with
        .iter()
        .rev()
        .find(|s| s.elapsed_min <= last.elapsed_min - 30.0)?;
    let (a, b) = (from.cycles[id], last.cycles[id]);
    (b.ok == a.ok && b.failed > a.failed).then_some((from, last))
}

/// What the samples so far say.
pub fn analyse(info: &RunInfo, samples: &[Sample]) -> Analysis {
    let th = &info.thresholds;
    let mut findings = Vec::new();
    let mut trends = Vec::new();
    let fail = |what: String, evidence: String| Finding {
        severity: Severity::Fail,
        what,
        evidence,
    };
    let warn = |what: String, evidence: String| Finding {
        severity: Severity::Warn,
        what,
        evidence,
    };

    // The end, when it was not the run's time: a crash, a hang, a setup that did not finish, a stop.
    let at = info.end_min.map(hm).unwrap_or_else(|| "?".into());
    let reason = info.reason.clone().unwrap_or_default();
    match info.state.as_str() {
        "crashed" => findings.push(fail(format!("Termpaper crashed at {at}"), reason)),
        "hung" => findings.push(fail(format!("Termpaper hung at {at}"), reason)),
        "focused" => findings.push(fail(
            format!("A window of the run took the focus at {at}"),
            reason,
        )),
        "failed" => findings.push(fail(
            format!("The run's setup did not finish ({at})"),
            reason,
        )),
        "stopped" => findings.push(Finding {
            severity: Severity::Info,
            what: format!("Stopped early at {at}: the results collected so far"),
            evidence: reason,
        }),
        _ => {}
    }

    let all = steady(samples);
    let after: Vec<&Sample> = all
        .iter()
        .copied()
        .filter(|s| s.elapsed_min >= th.warmup_min)
        .collect();
    let long_enough = after.len() >= 4
        && after.last().map_or(0.0, |s| s.elapsed_min)
            - after.first().map_or(0.0, |s| s.elapsed_min)
            >= th.min_trend_min;
    let provisional = !long_enough;
    let used: Vec<&Sample> = if long_enough { after } else { all.clone() };
    let hours = |s: &Sample| s.elapsed_min / 60.0;
    let mut add = |t: Option<Trend>, what: &str, findings: &mut Vec<Finding>| {
        let Some(t) = t else { return };
        if t.over {
            let unit = if t.unit.is_empty() {
                String::new()
            } else {
                format!(" {}", t.unit)
            };
            let evidence = format!(
                "{}{unit} from {} to {} over {} samples ({} to {}): {:+}{unit}/h (limit {}), {:+} in all (at least {})",
                t.series,
                r1(t.first),
                r1(t.last),
                t.samples,
                hm(used.first().map_or(0.0, |s| s.elapsed_min)),
                hm(used.last().map_or(0.0, |s| s.elapsed_min)),
                r1(t.per_hour),
                r1(t.limit_per_hour),
                r1(t.growth),
                r1(t.min_growth)
            );
            let what = if provisional {
                format!("{what} (provisional: before the warm-up's end and its half hour after)")
            } else {
                what.to_string()
            };
            findings.push(if provisional {
                warn(what, evidence)
            } else {
                fail(what, evidence)
            });
        }
        trends.push(t);
    };

    let series = |f: &dyn Fn(&Sample) -> f64| -> Vec<(f64, f64)> {
        used.iter().map(|s| (hours(s), f(s))).collect()
    };
    // Every process but the known residuals (judged one by one, as warnings, below), and where the pages
    // are judged by their recycle bound (`pages_bounded`), but the pages too.
    let os = info.os.clone();
    let bounded = pages_bounded(&info.os);
    add(
        trend(
            if bounded {
                "Private memory, all but the known residuals and the pages (judged by their recycle bound)"
            } else {
                "Private memory, all but the known residuals"
            },
            "MB",
            &series(&|s| {
                s.procs
                    .iter()
                    .filter(|p| known_residual(p, &os).is_none() && !(bounded && web_content(p)))
                    .map(|p| p.private_mb.or(p.rss_mb).unwrap_or(0.0))
                    .sum()
            }),
            th.mem_mb_per_h,
            th.mem_pct_per_h,
            th.mem_min_growth_mb,
        ),
        "Steady memory growth",
        &mut findings,
    );
    add(
        trend(
            "Processes",
            "",
            &series(&|s| s.totals(None).count),
            th.procs_per_h,
            0.0,
            th.procs_min_growth,
        ),
        "The number of processes grows",
        &mut findings,
    );
    if used.iter().all(|s| s.has_handles()) {
        add(
            trend(
                "Handles or open files",
                "",
                &series(&|s| s.totals(None).handles),
                th.handles_per_h,
                0.0,
                th.handles_min_growth,
            ),
            "Handles or open files grow",
            &mut findings,
        );
    }
    if used.iter().all(|s| s.has_threads()) {
        add(
            trend(
                "Threads",
                "",
                &series(&|s| s.totals(None).threads),
                th.threads_per_h,
                0.0,
                th.threads_min_growth,
            ),
            "Threads grow",
            &mut findings,
        );
    }
    // Each long-lived process: there in every sample the trend is read from.
    if let Some(first) = used.first() {
        for p in &first.procs {
            let mut points = Vec::new();
            for s in &used {
                match s.procs.iter().find(|q| q.pid == p.pid && q.name == p.name) {
                    Some(q) => points.push((hours(s), q.private_mb.or(q.rss_mb).unwrap_or(0.0))),
                    None => break,
                }
            }
            if points.len() == used.len() && web_content(p) {
                // A page's process: judged with the others, net of the stills they hold (below). Its own
                // trend is kept for the report, and noted when it rises.
                if let Some(mut t) = trend(
                    &format!("{} {} ({}, a page's process)", p.name, p.pid, p.role),
                    "MB",
                    &points,
                    th.proc_mb_per_h,
                    0.0,
                    th.proc_min_growth_mb,
                ) {
                    if t.over {
                        findings.push(Finding {
                            severity: Severity::Info,
                            what: format!("Memory growth in {} {}, judged net of the stills held", p.name, p.pid),
                            evidence: format!(
                                "{:+} MB/h ({} to {} MB): the pages' processes are judged together, net of the stills their windows hold (\"Pages' processes, net of the stills held\")",
                                r1(t.per_hour),
                                r1(t.first),
                                r1(t.last)
                            ),
                        });
                    }
                    t.over = false; // noted above, not failed: the net series decides
                    add(Some(t), "", &mut findings);
                }
            } else if let (true, Some(why)) =
                (points.len() == used.len(), known_residual(p, &info.os))
            {
                if let Some(mut t) = trend(
                    &format!("{} {} ({}, a known residual)", p.name, p.pid, p.role),
                    "MB",
                    &points,
                    th.proc_mb_per_h,
                    0.0,
                    th.proc_min_growth_mb,
                ) {
                    if t.over {
                        findings.push(warn(
                            format!(
                                "Memory growth in {} {}: a known residual, {why}",
                                p.name, p.pid
                            ),
                            format!(
                                "{:+} MB/h, {:+} in all ({} to {} MB)",
                                r1(t.per_hour),
                                r1(t.growth),
                                r1(t.first),
                                r1(t.last)
                            ),
                        ));
                    }
                    t.over = false; // warned above, never failed
                    add(Some(t), "", &mut findings);
                }
            } else if points.len() == used.len() {
                add(
                    trend(
                        &match &p.kind {
                            Some(kind) => format!("{} {} ({}, {kind})", p.name, p.pid, p.role),
                            None => format!("{} {} ({})", p.name, p.pid, p.role),
                        },
                        "MB",
                        &points,
                        th.proc_mb_per_h,
                        0.0,
                        th.proc_min_growth_mb,
                    ),
                    &format!("Memory growth in {} {}", p.name, p.pid),
                    &mut findings,
                );
            }
        }
    }

    // Termpaper's own malloc heap (where its dev harness reads it): what it holds itself, apart from the
    // driver's mappings in its private memory.
    if used.iter().all(|s| s.termpaper_heap_mb.is_some()) {
        add(
            trend(
                "Termpaper's malloc heap",
                "MB",
                &series(&|s| s.termpaper_heap_mb.unwrap_or(0.0)),
                th.proc_mb_per_h,
                0.0,
                th.proc_min_growth_mb,
            ),
            "Termpaper's malloc heap grows",
            &mut findings,
        );
    }

    // The pages' processes together (WebView2's renderers, WebKitGTK's web processes, the Mac's WebContent),
    // less the stills every window holds: the stills are judged against their budget (below), and what
    // is left must level off. Stills counted once (their bytes as the page holds them).
    // On the Mac that growth warns (the ruling of 2026-11-16: WebKit's memory there, bounded by page
    // recycling); what fails there is a page past its recycle threshold and not recycled, or past the
    // hard ceiling (`bounded_pages`, below).
    let mac = bounded;
    if used.iter().all(|s| s.procs.iter().any(web_content)) {
        let net = trend(
            "Pages' processes, net of the stills held",
            "MB",
            &series(&|s| {
                let pages: f64 = s
                    .procs
                    .iter()
                    .filter(|p| web_content(p))
                    .map(|p| p.private_mb.or(p.rss_mb).unwrap_or(0.0))
                    .sum();
                let stills: f64 = s.renderer.values().map(|r| r.frozen_bytes / MB).sum();
                pages - stills
            }),
            th.mem_mb_per_h,
            0.0,
            th.mem_min_growth_mb,
        );
        if let (true, Some(mut t)) = (mac, net) {
            if t.over {
                findings.push(warn(
                    "Memory growth in the pages' processes, net of the stills held: bounded here by page recycling".to_string(),
                    format!(
                        "{:+} MB/h, {:+} in all ({} to {} MB)",
                        r1(t.per_hour),
                        r1(t.growth),
                        r1(t.first),
                        r1(t.last)
                    ),
                ));
            }
            t.over = false;
            add(Some(t), "", &mut findings);
        }
        findings.extend(bounded_pages(samples, recycle_mb(&info.os)));
    }
    if !mac && used.iter().all(|s| s.procs.iter().any(web_content)) {
        add(
            trend(
                "Pages' processes, net of the stills held",
                "MB",
                &series(&|s| {
                    let pages: f64 = s
                        .procs
                        .iter()
                        .filter(|p| web_content(p))
                        .map(|p| p.private_mb.or(p.rss_mb).unwrap_or(0.0))
                        .sum();
                    let stills: f64 = s.renderer.values().map(|r| r.frozen_bytes / MB).sum();
                    pages - stills
                }),
                th.mem_mb_per_h,
                0.0,
                th.mem_min_growth_mb,
            ),
            "Memory growth in the pages' processes, net of the stills held",
            &mut findings,
        );
    }

    // Each window's renderer: its counts level off, and its contexts are not lost again and again. Read
    // over the samples that have the window's reading; a window read in fewer than three has no trend.
    let windows: BTreeSet<&String> = used.iter().flat_map(|s| s.renderer.keys()).collect();
    const MB: f64 = 1048576.0;
    type Count = fn(&Renderer) -> f64;
    let counts: [(&str, &str, Count, f64, f64); 5] = [
        (
            "WebGL contexts",
            "",
            |r| r.webgl_contexts,
            th.renderer_contexts_per_h,
            th.renderer_contexts_min_growth,
        ),
        (
            "canvas pages",
            "",
            |r| r.canvas_pages,
            th.renderer_pages_per_h,
            th.renderer_pages_min_growth,
        ),
        (
            "live pages",
            "",
            |r| r.live_pages,
            th.renderer_pages_per_h,
            th.renderer_pages_min_growth,
        ),
        (
            "textures",
            "",
            |r| r.textures,
            th.renderer_textures_per_h,
            th.renderer_textures_min_growth,
        ),
        (
            "glyph atlas",
            "MB",
            |r| r.atlas_bytes / MB,
            th.renderer_mb_per_h,
            th.renderer_min_growth_mb,
        ),
    ];
    for id in &windows {
        let read: Vec<(f64, &Renderer)> = used
            .iter()
            .filter_map(|s| s.renderer.get(*id).map(|r| (hours(s), r)))
            .collect();
        for (name, unit, value, limit, least) in counts {
            let points: Vec<(f64, f64)> = read.iter().map(|(h, r)| (*h, value(r))).collect();
            add(
                trend(
                    &format!("Window {id}: {name}"),
                    unit,
                    &points,
                    limit,
                    0.0,
                    least,
                ),
                &format!("Window {id}'s {name} grow"),
                &mut findings,
            );
        }
        // Held until a budget needs the room: within the budget, whatever the trend.
        for (name, value, budget) in [
            (
                "canvases held",
                read.iter()
                    .map(|(h, r)| (*h, r.texture_bytes / MB))
                    .collect::<Vec<_>>(),
                th.renderer_canvas_budget_mb,
            ),
            (
                "blob storage",
                read.iter().map(|(h, r)| (*h, r.blob_bytes / MB)).collect(),
                th.renderer_blob_budget_mb,
            ),
            (
                "frozen stills",
                read.iter()
                    .map(|(h, r)| (*h, r.frozen_bytes / MB))
                    .collect(),
                th.renderer_canvas_budget_mb,
            ),
        ] {
            if let Some((h, top)) = value.iter().copied().max_by(|a, b| a.1.total_cmp(&b.1)) {
                if top > budget {
                    findings.push(fail(
                        format!("Window {id}'s {name}: over its budget"),
                        format!("{} MB at {} (budget {budget} MB)", r1(top), hm(h * 60.0)),
                    ));
                }
            }
        }
        if let (Some(first), Some(last)) = (read.first(), read.last()) {
            let lost = last.1.context_losses - first.1.context_losses;
            if lost > 0.0 {
                let evidence = format!(
                    "{lost} lost from {} to {} ({} since the window's page started; limit {})",
                    hm(first.0 * 60.0),
                    hm(last.0 * 60.0),
                    last.1.context_losses,
                    th.context_losses_max
                );
                let what = format!("Window {id}'s WebGL contexts were lost");
                findings.push(if lost > th.context_losses_max && !provisional {
                    fail(what, evidence)
                } else {
                    warn(what, evidence)
                });
            }
        }
    }

    // The CPU while idle: the readings with every loop parked, the baseline's start-up aside.
    let idle: Vec<(f64, f64)> = samples
        .iter()
        .filter(|s| s.quiet && s.kind != "baseline" && !s.procs.is_empty())
        .map(|s| (s.elapsed_min, s.totals(None).cpu_pct))
        .collect();
    if idle.len() >= 3 {
        let mut values: Vec<f64> = idle.iter().map(|p| p.1).collect();
        let med = median(&mut values.clone());
        let last3: Vec<f64> = values[values.len() - 3..].to_vec();
        let peak = idle
            .iter()
            .copied()
            .fold((0.0, 0.0), |m, p| if p.1 > m.1 { p } else { m });
        let readings = idle
            .iter()
            .rev()
            .take(6)
            .rev()
            .map(|(m, v)| format!("{} {}%", hm(*m), r1(*v)))
            .collect::<Vec<_>>()
            .join(", ");
        if med > th.idle_cpu_pct {
            findings.push(fail(
                "Termpaper's CPU is high while its windows are idle".into(),
                format!(
                    "median {}% of a core over {} idle readings (limit {}%); the last: {readings}",
                    r1(med),
                    idle.len(),
                    th.idle_cpu_pct
                ),
            ));
        } else if last3.iter().all(|v| *v > th.idle_cpu_pct) {
            findings.push(fail(
                "Termpaper's CPU while idle has risen and stays high".into(),
                format!(
                    "the last three idle readings over {}%: {readings}",
                    th.idle_cpu_pct
                ),
            ));
        } else if peak.1 > th.idle_cpu_pct {
            values.retain(|v| *v > th.idle_cpu_pct);
            findings.push(warn(
                "A spike of CPU while idle".into(),
                format!(
                    "{} of {} idle readings over {}%, the highest {}% at {}; the median {}%",
                    values.len(),
                    idle.len(),
                    th.idle_cpu_pct,
                    r1(peak.1),
                    hm(peak.0),
                    r1(med)
                ),
            ));
        }
    }

    // Termpaper's windows are web views: a sample of Termpaper with none of their processes is the sampler
    // missing them (the Mac's WebKit services are not its children), and every number in it is short.
    let blind: Vec<&Sample> = samples
        .iter()
        .filter(|s| !matches!(s.kind.as_str(), "crash" | "hang"))
        .filter(|s| {
            s.procs.iter().any(|p| p.role == "main") && !s.procs.iter().any(|p| p.role == "webview")
        })
        .collect();
    if !blind.is_empty() {
        findings.push(fail(
            "The sampler found none of Termpaper's web view processes".into(),
            format!(
                "{} of {} samples have Termpaper but no web view process (at {}): its memory, CPU and counts leave them out",
                blind.len(),
                samples.len(),
                blind.iter().take(5).map(|s| hm(s.elapsed_min)).collect::<Vec<_>>().join(", ")
            ),
        ));
    }

    if !info.front.is_empty() {
        findings.push(warn(
            format!(
                "An app of the run came to the front {} time(s), by the user's hand",
                info.front.len()
            ),
            info.front
                .iter()
                .take(5)
                .cloned()
                .collect::<Vec<_>>()
                .join("; "),
        ));
    }

    // The windows' loops: most cycles failing is a failure; any failing, a warning.
    for l in &info.loops {
        let ran = l.ok + l.failed;
        let top = l
            .errors
            .iter()
            .take(3)
            .map(|e| format!("{}x {}", e.count, e.message))
            .collect::<Vec<_>>()
            .join("; ");
        if ran >= th.loop_min_cycles && l.failed as f64 > th.loop_failure_rate * ran as f64 {
            findings.push(fail(
                format!("{}: most of its cycles failed", l.title),
                format!(
                    "{} of {} cycles failed (limit {}%): {top}",
                    l.failed,
                    ran,
                    th.loop_failure_rate * 100.0
                ),
            ));
        } else if l.failed > 0 {
            findings.push(warn(
                format!("{}: {} of {} cycles failed", l.title, l.failed, ran),
                top.clone(),
            ));
        }
        let elapsed = info
            .end_min
            .or(samples.last().map(|s| s.elapsed_min))
            .unwrap_or(0.0);
        if l.ok == 0 && elapsed >= 30.0 {
            findings.push(fail(
                format!("{}: no cycle finished", l.title),
                format!(
                    "{} minutes in, {} cycles failed and none passed",
                    r1(elapsed),
                    l.failed
                ),
            ));
        } else if let Some((from, to)) = stalled_passes(samples, &l.id) {
            // None passed in the last 30 minutes, though it ran: a loop that broke late.
            let (a, b) = (from.cycles[&l.id], to.cycles[&l.id]);
            findings.push(fail(
                format!("{}: no cycle passed in the last 30 minutes", l.title),
                format!(
                    "from {} to {} its passes stayed at {} while {} more failed: {top}",
                    hm(from.elapsed_min),
                    hm(to.elapsed_min),
                    b.ok,
                    b.failed - a.failed
                ),
            ));
        }
    }

    // The loops' pace: the last hour's against the first hour after the warm-up.
    if let (Some(a), Some(b)) = (
        used.first(),
        used.iter()
            .rev()
            .find(|s| s.elapsed_min <= used.last().map_or(0.0, |l| l.elapsed_min) - 60.0),
    ) {
        let z = used.last().unwrap();
        let a_end = used.iter().find(|s| s.elapsed_min >= a.elapsed_min + 60.0);
        if let Some(a_end) = a_end.filter(|e| e.elapsed_min <= b.elapsed_min) {
            for id in z.cycles.keys() {
                let n = |s: &Sample| s.cycles.get(id).map_or(0.0, |c| (c.ok + c.failed) as f64);
                let rate = |x: &Sample, y: &Sample| {
                    (n(y) - n(x)) / ((y.elapsed_min - x.elapsed_min) / 60.0)
                };
                let early = rate(a, a_end);
                let late = rate(b, z);
                if early > 0.0 && late < early * 0.5 {
                    findings.push(warn(
                        format!("Loop {id} has slowed"),
                        format!(
                            "{} cycles an hour after the warm-up, {} in the last hour",
                            r1(early),
                            r1(late)
                        ),
                    ));
                }
            }
        }
    }

    // termpaper.log's growth: what was written, counted over its moves aside (at 1 MB while it runs: a
    // sample smaller than the one before is a new file, all of it written since).
    let logs = log_written(
        all.iter()
            .filter_map(|s| s.log_bytes.map(|b| (hours(s), b))),
    );
    if logs.len() >= 3 {
        let per_day = theil_sen(&logs) * 24.0;
        if per_day > th.log_mb_per_day {
            findings.push(warn(
                "termpaper.log grows fast".into(),
                format!(
                    "{} MB a day at this rate (warned past {}): Termpaper keeps 1 MB and one old file of it, but writes this much",
                    r1(per_day),
                    th.log_mb_per_day
                ),
            ));
        }
    }

    // The system's memory, which others use too: said when it ran low.
    if let Some(low) = samples
        .iter()
        .filter(|s| s.system.mem_total_mb > 0.0)
        .min_by(|a, b| {
            a.system
                .mem_available_mb
                .total_cmp(&b.system.mem_available_mb)
        })
    {
        if low.system.mem_available_mb < low.system.mem_total_mb * 0.1 {
            findings.push(warn(
                "The system's memory ran low".into(),
                format!(
                    "{} MB of {} available at {}",
                    r1(low.system.mem_available_mb),
                    r1(low.system.mem_total_mb),
                    hm(low.elapsed_min)
                ),
            ));
        }
    }
    if provisional && !all.is_empty() {
        findings.push(Finding {
            severity: Severity::Info,
            what: "The trends are provisional".into(),
            evidence: format!(
                "they are read over the whole run so far ({} samples): a trend counts once {} min have passed after the {}-min warm-up",
                all.len(),
                th.min_trend_min,
                th.warmup_min
            ),
        });
    }
    findings.sort_by_key(|f| f.severity);
    Analysis {
        passed: !findings.iter().any(|f| f.severity == Severity::Fail),
        provisional,
        findings,
        trends,
        trend_from_min: used.first().map(|s| s.elapsed_min),
        trend_to_min: used.last().map(|s| s.elapsed_min),
    }
}

fn cell(text: &str) -> String {
    text.replace('|', "\\|").replace(['\r', '\n'], " ")
}

fn opt(v: Option<f64>) -> String {
    v.map_or("-".into(), |v| format!("{}", r1(v)))
}

/// Termpaper's average CPU from sample `a` to `b` (percent of one core): the CPU seconds the processes in
/// both spent between them (one that came and went between is not counted).
fn busy_cpu(a: &Sample, b: &Sample) -> Option<f64> {
    let dt = (b.elapsed_min - a.elapsed_min) * 60.0;
    if dt <= 0.0 {
        return None;
    }
    let spent: f64 = b
        .procs
        .iter()
        .filter_map(|p| {
            a.procs
                .iter()
                .find(|q| q.pid == p.pid && q.name == p.name)
                .map(|q| (p.cpu_s - q.cpu_s).max(0.0))
        })
        .sum();
    Some(spent / dt * 100.0)
}

fn sample_row(out: &mut String, s: &Sample, before: Option<&Sample>, loops: &[String]) {
    let t = s.totals(None);
    let cycles = loops
        .iter()
        .map(|id| {
            s.cycles
                .get(id)
                .map_or("-".into(), |c| format!("{}/{}", c.ok, c.failed))
        })
        .collect::<Vec<_>>()
        .join(" ");
    let _ = writeln!(
        out,
        "| {} | {}{} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |",
        hm(s.elapsed_min),
        s.kind,
        if s.quiet { "" } else { " (busy)" },
        t.count,
        web_views(s),
        r1(t.private_mb),
        r1(t.rss_mb),
        if s.has_handles() {
            format!("{}", t.handles)
        } else {
            "-".into()
        },
        if s.has_threads() {
            format!("{}", t.threads)
        } else {
            "-".into()
        },
        if s.quiet {
            format!("{}", r1(t.cpu_pct))
        } else {
            "-".into()
        },
        before
            .and_then(|b| busy_cpu(b, s))
            .map_or("-".into(), |v| format!("{}", r1(v))),
        opt(s.system.cpu_pct),
        r1(s.system.mem_available_mb),
        s.log_bytes.map_or("-".into(), |b| format!("{}", b / 1024)),
        cycles
    );
}

const SAMPLE_HEAD: &str = "| at | sample | processes | web views | private MB | RSS MB | handles | threads | idle CPU % | CPU % since the last | system CPU % | system MB free | log KB | cycles ok/failed |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n";

/// The report: the verdict and why, the run, the findings with their evidence, the trends, a crash's or a
/// hang's last samples, the samples by the hour, the loops and their errors, and the thresholds.
pub fn report(info: &RunInfo, samples: &[Sample], a: &Analysis, written: &str) -> String {
    let mut out = String::new();
    let verdict = if !a.passed {
        "FAIL"
    } else if info.state == "running" {
        "PASS so far"
    } else {
        "PASS"
    };
    let _ = writeln!(
        out,
        "# {}: {} — {verdict}{}\n",
        info.title,
        info.platform,
        if a.provisional { " (provisional)" } else { "" }
    );
    let fails: Vec<&Finding> = a
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Fail)
        .collect();
    if fails.is_empty() {
        let _ = writeln!(out, "No pathological trend, crash or hang.\n");
    } else {
        let _ = writeln!(
            out,
            "Failed: {}.\n",
            fails
                .iter()
                .map(|f| f.what.as_str())
                .collect::<Vec<_>>()
                .join("; ")
        );
    }
    let elapsed = info
        .end_min
        .or(samples.last().map(|s| s.elapsed_min))
        .unwrap_or(0.0);
    let state = match info.state.as_str() {
        "running" => "running".to_string(),
        "finished" => "finished: its time was up".to_string(),
        "stopped" => "stopped early".to_string(),
        other => other.to_string(),
    };
    let _ = writeln!(out, "- **Written:** {written}");
    let _ = writeln!(out, "- **Platform:** {} ({})", info.platform, info.os);
    let _ = writeln!(
        out,
        "- **Started:** {}; **ran** {} of {} planned; **state:** {state}",
        info.started,
        hm(elapsed),
        hm(info.planned_min)
    );
    if let Some(reason) = &info.reason {
        let _ = writeln!(out, "- **Why it ended:** {}", cell(reason));
    }
    let _ = writeln!(out, "- **Termpaper:** {}", info.termpaper);
    let _ = writeln!(
        out,
        "- **Shell:** {}; **full-screen program:** {}",
        info.shell,
        info.fullscreen.as_deref().unwrap_or("none here (skipped)")
    );
    let _ = writeln!(
        out,
        "- **Samples:** {} (every {} min); trends from {} to {} after a {}-min warm-up",
        samples.len(),
        info.sample_min,
        a.trend_from_min.map_or("-".into(), hm),
        a.trend_to_min.map_or("-".into(), hm),
        info.thresholds.warmup_min
    );
    for note in &info.notes {
        let _ = writeln!(out, "- {}", cell(note));
    }

    let _ = writeln!(out, "\n## Findings\n");
    if a.findings.is_empty() {
        let _ = writeln!(out, "None.");
    }
    for f in &a.findings {
        let mark = match f.severity {
            Severity::Fail => "**FAIL**",
            Severity::Warn => "warning",
            Severity::Info => "note",
        };
        let _ = writeln!(out, "- {mark}: {}. {}", f.what, f.evidence);
    }

    if matches!(info.state.as_str(), "crashed" | "hung") {
        let _ = writeln!(
            out,
            "\n## The {} and the last samples\n",
            if info.state == "crashed" {
                "crash"
            } else {
                "hang"
            }
        );
        let _ = writeln!(
            out,
            "At {} ({}): {}\n",
            hm(elapsed),
            info.ended.as_deref().unwrap_or("?"),
            cell(info.reason.as_deref().unwrap_or(""))
        );
        out.push_str(SAMPLE_HEAD);
        let ids: Vec<String> = info.loops.iter().map(|l| l.id.clone()).collect();
        let start = samples.len().saturating_sub(4);
        for (i, s) in samples.iter().enumerate().skip(start) {
            sample_row(&mut out, s, i.checked_sub(1).map(|j| &samples[j]), &ids);
        }
        let _ = writeln!(out, "\nThe evidence: samples.jsonl, log.jsonl, termpaper.log and termpaper-output.txt in this folder; the profile is kept.");
    }

    let _ = writeln!(
        out,
        "\n## Trends{}\n",
        if a.provisional {
            " (provisional)"
        } else {
            " after the warm-up"
        }
    );
    if a.trends.is_empty() {
        let _ = writeln!(out, "Not enough samples yet.");
    } else {
        let _ = writeln!(out, "| series | samples | first | last | per hour | in all | limit per hour | least growth | |\n|---|---|---|---|---|---|---|---|---|");
        for t in &a.trends {
            let _ = writeln!(
                out,
                "| {} {} | {} | {} | {} | {:+} | {:+} | {} | {} | {} |",
                cell(&t.series),
                t.unit,
                t.samples,
                r1(t.first),
                r1(t.last),
                r1(t.per_hour),
                r1(t.growth),
                r1(t.limit_per_hour),
                r1(t.min_growth),
                if t.over { "**over**" } else { "ok" }
            );
        }
    }

    // Each window's renderer, first and last of the trend's samples.
    let read: Vec<&Sample> = steady(samples)
        .into_iter()
        .filter(|s| a.trend_from_min.is_some_and(|f| s.elapsed_min >= f) && !s.renderer.is_empty())
        .collect();
    if let (Some(first), Some(last)) = (read.first(), read.last()) {
        let _ = writeln!(out, "\n## Renderer by window\n");
        let _ = writeln!(out, "At {} and {}: WebGL contexts, contexts lost since the window started, canvas pages running, live pages, pages made, textures, the MB of the canvases held (live and frozen stills), glyph atlas pages and MB, blob MB.\n", hm(first.elapsed_min), hm(last.elapsed_min));
        let _ = writeln!(out, "| window | contexts | lost | canvas pages | live pages | pages made | textures | canvases MB | atlas pages | atlas MB | blob MB |\n|---|---|---|---|---|---|---|---|---|---|---|");
        let mb = |b: f64| r1(b / 1048576.0);
        for (id, b) in &last.renderer {
            let a = first.renderer.get(id).cloned().unwrap_or_default();
            let _ = writeln!(
                out,
                "| {id} | {} → {} | {} → {} | {} → {} | {} → {} | {} → {} | {} → {} | {} → {} | {} → {} | {} → {} | {} → {} |",
                a.webgl_contexts, b.webgl_contexts, a.context_losses, b.context_losses,
                a.canvas_pages, b.canvas_pages, a.live_pages, b.live_pages, a.pages_made, b.pages_made,
                a.textures, b.textures, mb(a.texture_bytes), mb(b.texture_bytes),
                a.atlas_pages, b.atlas_pages, mb(a.atlas_bytes), mb(b.atlas_bytes),
                mb(a.blob_bytes), mb(b.blob_bytes)
            );
        }
    }

    // By role, first and last of the trend's samples: where memory went.
    let used: Vec<&Sample> = steady(samples)
        .into_iter()
        .filter(|s| a.trend_from_min.is_some_and(|f| s.elapsed_min >= f))
        .collect();
    if let (Some(first), Some(last)) = (used.first(), used.last()) {
        let _ = writeln!(out, "\n## By kind of process\n");
        let _ = writeln!(out, "| kind | processes | private MB at {} | at {} | RSS MB at {} | at {} |\n|---|---|---|---|---|---|", hm(first.elapsed_min), hm(last.elapsed_min), hm(first.elapsed_min), hm(last.elapsed_min));
        for role in ROLES {
            let (a1, b1) = (first.totals(Some(role)), last.totals(Some(role)));
            if a1.count + b1.count == 0.0 {
                continue;
            }
            let _ = writeln!(
                out,
                "| {role} | {} → {} | {} | {} | {} | {} |",
                a1.count,
                b1.count,
                r1(a1.private_mb),
                r1(b1.private_mb),
                r1(a1.rss_mb),
                r1(b1.rss_mb)
            );
        }
    }

    let _ = writeln!(
        out,
        "\n## Samples{}\n",
        if samples.len() > 30 {
            ", by the hour"
        } else {
            ""
        }
    );
    if samples.is_empty() {
        let _ = writeln!(out, "None yet.");
    } else {
        out.push_str(SAMPLE_HEAD);
        let ids: Vec<String> = info.loops.iter().map(|l| l.id.clone()).collect();
        let mut shown = BTreeSet::new();
        if samples.len() <= 30 {
            shown.extend(0..samples.len());
        } else {
            shown.insert(0);
            let mut mark = 60.0;
            for (i, s) in samples.iter().enumerate() {
                if s.elapsed_min >= mark {
                    shown.insert(i);
                    while mark <= s.elapsed_min {
                        mark += 60.0;
                    }
                }
            }
            shown.insert(samples.len() - 1);
        }
        let mut before: Option<&Sample> = None;
        for i in shown {
            sample_row(
                &mut out,
                &samples[i],
                before.or(i.checked_sub(1).map(|j| &samples[j])),
                &ids,
            );
            before = Some(&samples[i]);
        }
        let _ = writeln!(out, "\nIdle CPU: Termpaper's processes with every loop parked, over the sampler's span, percent of one core. (busy): a loop did not park in time, so that reading is not an idle one.");
    }

    let _ = writeln!(out, "\n## The windows' loops\n");
    let _ = writeln!(out, "| loop | window | cycles passed | failed | mean cycle s | last cycle s |\n|---|---|---|---|---|---|");
    for l in &info.loops {
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} | {} | {} |",
            cell(&l.title),
            l.window,
            l.ok,
            l.failed,
            opt(l.mean_cycle_s),
            opt(l.last_cycle_s)
        );
    }
    let errors: BTreeMap<&str, &Vec<ErrorCount>> = info
        .loops
        .iter()
        .filter(|l| !l.errors.is_empty())
        .map(|l| (l.title.as_str(), &l.errors))
        .collect();
    for (title, list) in errors {
        let _ = writeln!(out, "\n{title}'s errors:\n");
        for e in list.iter().take(10) {
            let _ = writeln!(
                out,
                "- {}x, {} to {}: {}",
                e.count,
                hm(e.first_min),
                hm(e.last_min),
                cell(&e.message)
            );
        }
    }

    let th = &info.thresholds;
    let _ = writeln!(out, "\n## Thresholds\n");
    let _ = writeln!(
        out,
        "A trend is read after a {}-min warm-up, and counts once {} min of samples follow it (provisional before: a warning at most). A series fails when its Theil-Sen slope is over its limit, its growth over the trend at least its least growth, and its second half higher than its first.\n",
        th.warmup_min, th.min_trend_min
    );
    let _ = writeln!(out, "- private memory, all of Termpaper's processes: {} MB/h or {}% of its median an hour, whichever is more; at least {} MB", th.mem_mb_per_h, th.mem_pct_per_h, th.mem_min_growth_mb);
    let _ = writeln!(
        out,
        "- one process there the whole trend: {} MB/h, at least {} MB",
        th.proc_mb_per_h, th.proc_min_growth_mb
    );
    let _ = writeln!(out, "- processes: {}/h, at least {}; handles or open files: {}/h, at least {}; threads: {}/h, at least {}", th.procs_per_h, th.procs_min_growth, th.handles_per_h, th.handles_min_growth, th.threads_per_h, th.threads_min_growth);
    let _ = writeln!(out, "- CPU while idle: a median over {}% of a core, or the last three readings over it (a single spike warns)", th.idle_cpu_pct);
    let _ = writeln!(out, "- a window's loop: over {}% of its cycles failed, with {} or more run; or none passed in the last 30 min", th.loop_failure_rate * 100.0, th.loop_min_cycles);
    let _ = writeln!(
        out,
        "- a sample of Termpaper with none of its web view processes (the sampler missing them)"
    );
    let _ = writeln!(out, "- each window's renderer: WebGL contexts {}/h, at least {}; canvas pages and live pages {}/h, at least {}; textures {}/h, at least {}; the glyph atlas {} MB/h, at least {} MB; the canvases held (live, and frozen stills, let go as the budget needs) within {} MB and the blobs within {} MB; contexts lost over the trend: more than {} fails, any warns", th.renderer_contexts_per_h, th.renderer_contexts_min_growth, th.renderer_pages_per_h, th.renderer_pages_min_growth, th.renderer_textures_per_h, th.renderer_textures_min_growth, th.renderer_mb_per_h, th.renderer_min_growth_mb, th.renderer_canvas_budget_mb, th.renderer_blob_budget_mb, th.context_losses_max);
    let _ = writeln!(out, "- a crash (Termpaper's exit, or a window of the test gone) or a hang (Termpaper or a window's page not answering, or a loop making no progress) fails at once and stops the run");
    let _ = writeln!(out, "- warnings only: termpaper.log over {} MB a day, the system's memory under 10% free, a loop's pace halved", th.log_mb_per_day);
    out
}

#[cfg(test)]
mod tests {
    use super::super::sample::{Cycles, Proc, System};
    use super::*;

    /// A run of `hours` sampled every 5 minutes: Termpaper (main), two web view processes and two shells,
    /// each sample made by `at` (the minute, and the processes to change).
    fn run(hours: f64, at: impl Fn(f64, &mut Vec<Proc>, &mut f64)) -> Vec<Sample> {
        let mut out = Vec::new();
        let mut minute = 0.0;
        while minute <= hours * 60.0 + 1e-9 {
            let mut procs = vec![
                proc(10, "termpaper.exe", "main", 120.0, 900),
                proc(11, "msedgewebview2.exe", "webview", 300.0, 1200),
                proc(12, "msedgewebview2.exe", "webview", 200.0, 600),
                proc(20, "powershell.exe", "shell", 60.0, 500),
                proc(21, "OpenConsole.exe", "console", 8.0, 100),
            ];
            let mut idle = 2.0;
            at(minute, &mut procs, &mut idle);
            for p in &mut procs {
                p.cpu_s = minute * 6.0;
                p.cpu_pct = Some(idle / 5.0);
            }
            out.push(Sample {
                t: format!("m{minute}"),
                elapsed_min: minute,
                kind: if minute == 0.0 {
                    "baseline".into()
                } else {
                    "interval".into()
                },
                quiet: true,
                system: System {
                    cores: 8,
                    cpu_pct: Some(20.0),
                    mem_total_mb: 16000.0,
                    mem_available_mb: 8000.0,
                },
                procs,
                log_bytes: Some(100_000 + (minute as u64) * 100),
                cycles: BTreeMap::from([(
                    "selftest".to_string(),
                    Cycles {
                        ok: (minute * 2.0) as u64,
                        failed: 0,
                    },
                )]),
                renderer: BTreeMap::new(),
                termpaper_heap_mb: None,
            });
            minute += 5.0;
        }
        out
    }

    fn proc(pid: u32, name: &str, role: &str, mb: f64, handles: u64) -> Proc {
        Proc {
            pid,
            ppid: 1,
            name: name.into(),
            cpu_s: 0.0,
            cpu_pct: Some(0.0),
            rss_mb: Some(mb * 1.2),
            private_mb: Some(mb),
            handles: Some(handles),
            threads: Some(20),
            role: role.into(),
            kind: None,
        }
    }

    fn info(state: &str, hours: f64) -> RunInfo {
        RunInfo {
            title: "Load and soak".into(),
            platform: "windows".into(),
            os: "windows".into(),
            started: "2026-11-11T00:00:00.000Z".into(),
            planned_min: 24.0 * 60.0,
            sample_min: 5.0,
            state: state.into(),
            end_min: Some(hours * 60.0),
            loops: vec![LoopInfo {
                id: "selftest".into(),
                title: "Window 1: the self test".into(),
                window: "main".into(),
                ok: 100,
                ..LoopInfo::default()
            }],
            ..RunInfo::default()
        }
    }

    fn fails(a: &Analysis) -> Vec<&str> {
        a.findings
            .iter()
            .filter(|f| f.severity == Severity::Fail)
            .map(|f| f.what.as_str())
            .collect()
    }

    /// A little noise, the same each run: memory up and down a few MB.
    fn wobble(minute: f64) -> f64 {
        ((minute * 7.0) % 11.0) - 5.0
    }

    #[test]
    fn a_flat_run_passes() {
        let samples = run(4.0, |m, procs, _| {
            for p in procs.iter_mut() {
                p.private_mb = p.private_mb.map(|v| v + wobble(m));
            }
        });
        let a = analyse(&info("finished", 4.0), &samples);
        assert!(a.passed, "{:?}", a.findings);
        assert!(!a.provisional);
        assert!(a.trends.iter().all(|t| !t.over), "{:?}", a.trends);
        let text = report(&info("finished", 4.0), &samples, &a, "now");
        assert!(text.contains("— PASS\n"), "{text}");
        assert!(text.contains("## Trends after the warm-up"));
    }

    /// A flat run whose windows' renderers read as `at` makes them (the minute, and the window's index).
    fn with_renderer(hours: f64, at: impl Fn(f64, usize) -> Renderer) -> Vec<Sample> {
        let mut samples = run(hours, |m, procs, _| {
            for p in procs.iter_mut() {
                p.private_mb = p.private_mb.map(|v| v + wobble(m));
            }
        });
        for s in &mut samples {
            for (i, id) in ["selftest", "builder", "history"].iter().enumerate() {
                s.renderer.insert(id.to_string(), at(s.elapsed_min, i));
            }
        }
        samples
    }

    /// A window as the soak's programs leave it: pages and textures up and down as programs come and go,
    /// levelling off; a few MB of atlas and blobs.
    fn busy(m: f64, i: usize) -> Renderer {
        let phase = ((m / 5.0) as usize + i) % 4;
        Renderer {
            webgl_contexts: 3.0 + (phase % 2) as f64,
            context_losses: 0.0,
            canvas_pages: phase as f64,
            live_pages: phase as f64 + 1.0,
            pages_made: m * 3.0,
            textures: 2.0 * phase as f64,
            texture_bytes: phase as f64 * 1048576.0,
            atlas_pages: 2.0,
            atlas_bytes: 2.0 * 1048576.0,
            blob_bytes: (phase % 2) as f64 * 40_000.0,
            frozen_bytes: 0.0,
            ..Renderer::default()
        }
    }

    #[test]
    fn a_renderer_whose_counts_level_off_passes_and_is_reported() {
        let samples = with_renderer(4.0, busy);
        let a = analyse(&info("finished", 4.0), &samples);
        assert!(a.passed, "{:?}", a.findings);
        assert!(
            a.trends
                .iter()
                .any(|t| t.series == "Window history: textures"),
            "{:?}",
            a.trends
        );
        let text = report(&info("finished", 4.0), &samples, &a, "now");
        assert!(text.contains("## Renderer by window"), "{text}");
        assert!(text.contains("| history | "), "{text}");
        assert!(text.contains("contexts lost over the trend"), "{text}");
    }

    #[test]
    fn a_renderer_count_that_keeps_climbing_fails() {
        // Window 2's textures and the MB of their canvases climb all day: pages left behind.
        let samples = with_renderer(4.0, |m, i| {
            let mut r = busy(m, i);
            if i == 1 {
                r.textures += m / 2.0;
                r.texture_bytes += m * 1048576.0;
                r.canvas_pages += m / 20.0;
            }
            r
        });
        let a = analyse(&info("finished", 4.0), &samples);
        let f = fails(&a);
        assert!(f.contains(&"Window builder's textures grow"), "{f:?}");
        assert!(f.contains(&"Window builder's canvas pages grow"), "{f:?}");
        assert!(
            !f.iter()
                .any(|w| w.contains("selftest") || w.contains("history")),
            "{f:?}"
        );
    }

    #[test]
    fn canvases_and_blobs_held_climb_to_their_budget_and_fail_past_it() {
        // Stills kept until the budget needs room: 140 MB an hour for 3 hours is within 576 MB.
        let within = with_renderer(4.0, |m, i| Renderer {
            texture_bytes: (m * 140.0 / 60.0).min(500.0) * 1048576.0,
            ..busy(m, i)
        });
        let a = analyse(&info("finished", 4.0), &within);
        assert!(a.passed, "{:?}", a.findings);
        let over = with_renderer(4.0, |m, i| Renderer {
            texture_bytes: if i == 2 { m * 4.0 * 1048576.0 } else { 0.0 },
            blob_bytes: if i == 0 { m * 6.0 * 1048576.0 } else { 0.0 },
            frozen_bytes: if i == 1 { m * 4.0 * 1048576.0 } else { 0.0 },
            ..busy(m, i)
        });
        let f = analyse(&info("finished", 4.0), &over);
        let f = fails(&f);
        assert!(
            f.contains(&"Window builder's frozen stills: over its budget"),
            "{f:?}"
        );
        assert!(
            f.contains(&"Window history's canvases held: over its budget"),
            "{f:?}"
        );
        assert!(
            f.contains(&"Window selftest's blob storage: over its budget"),
            "{f:?}"
        );
    }

    #[test]
    fn contexts_lost_again_and_again_fail_and_one_loss_warns() {
        let climbing = with_renderer(4.0, |m, i| Renderer {
            context_losses: if i == 0 { (m / 30.0).floor() } else { 0.0 },
            ..busy(m, i)
        });
        let a = analyse(&info("finished", 4.0), &climbing);
        assert_eq!(
            fails(&a),
            vec!["Window selftest's WebGL contexts were lost"]
        );
        let once = with_renderer(4.0, |m, i| Renderer {
            context_losses: if i == 2 && m > 120.0 { 1.0 } else { 0.0 },
            ..busy(m, i)
        });
        let b = analyse(&info("finished", 4.0), &once);
        assert!(b.passed, "{:?}", b.findings);
        assert!(
            b.findings.iter().any(|f| f.severity == Severity::Warn
                && f.what == "Window history's WebGL contexts were lost"),
            "{:?}",
            b.findings
        );
    }

    #[test]
    fn samples_without_a_renderer_reading_still_read() {
        // Older samples.jsonl lines have no renderer: they parse, and have no renderer trends.
        let line =
            r#"{"t":"x","elapsedMin":5.0,"kind":"interval","quiet":true,"system":{},"procs":[]}"#;
        let s: Sample = serde_json::from_str(line).unwrap();
        assert!(s.renderer.is_empty());
        let r: Renderer =
            serde_json::from_str(r#"{"webglContexts":2,"textureBytes":1024}"#).unwrap();
        assert_eq!(
            (r.webgl_contexts, r.texture_bytes, r.blob_bytes),
            (2.0, 1024.0, 0.0)
        );
    }

    #[test]
    fn steady_memory_growth_after_the_warm_up_fails_with_its_evidence() {
        // The web view's renderer leaks 30 MB an hour, from the start.
        let samples = run(4.0, |m, procs, _| {
            procs[1].private_mb = Some(300.0 + 0.5 * m + wobble(m))
        });
        let a = analyse(&info("finished", 4.0), &samples);
        assert!(!a.passed);
        let f = fails(&a);
        assert!(f.contains(&"Steady memory growth"), "{f:?}");
        assert!(
            f.iter()
                .any(|w| w.starts_with("Memory growth in msedgewebview2.exe 11")),
            "{f:?}"
        );
        let evidence = &a
            .findings
            .iter()
            .find(|x| x.what == "Steady memory growth")
            .unwrap()
            .evidence;
        assert!(evidence.contains("MB/h"), "{evidence}");
        let text = report(&info("finished", 4.0), &samples, &a, "now");
        assert!(text.contains("— FAIL"), "{text}");
        assert!(text.contains("**over**"));
    }

    #[test]
    fn growth_only_in_the_warm_up_passes() {
        // Window 3's scrollback filling: memory climbs for 40 minutes, then holds.
        let samples = run(3.0, |m, procs, _| {
            procs[2].private_mb = Some(200.0 + 4.0 * m.min(40.0) + wobble(m))
        });
        let a = analyse(&info("finished", 3.0), &samples);
        assert!(a.passed, "{:?}", a.findings);
    }

    #[test]
    fn a_short_run_is_provisional_and_warns_without_failing() {
        // The 1-hour report: the warm-up not over. A leak shows, as a warning.
        let samples = run(1.0, |m, procs, _| {
            procs[1].private_mb = Some(300.0 + 1.0 * m)
        });
        let a = analyse(&info("running", 1.0), &samples);
        assert!(a.provisional);
        assert!(a.passed, "{:?}", a.findings);
        assert!(
            a.findings.iter().any(|f| f.severity == Severity::Warn
                && f.what.starts_with("Steady memory growth (provisional")),
            "{:?}",
            a.findings
        );
        let text = report(&info("running", 1.0), &samples, &a, "now");
        assert!(text.contains("PASS so far (provisional)"), "{text}");
    }

    #[test]
    fn growing_processes_or_handles_fail() {
        // A shell left behind every 20 minutes, each with its handles.
        let samples = run(4.0, |m, procs, _| {
            for k in 0..(m / 20.0) as u32 {
                procs.push(proc(100 + k, "powershell.exe", "shell", 60.0, 500));
            }
        });
        let a = analyse(&info("finished", 4.0), &samples);
        let f = fails(&a);
        assert!(f.contains(&"The number of processes grows"), "{f:?}");
        assert!(f.contains(&"Handles or open files grow"), "{f:?}");
        // Handles alone, the processes steady.
        let samples = run(4.0, |m, procs, _| {
            procs[0].handles = Some(900 + (m * 3.0) as u64)
        });
        let f2 = analyse(&info("finished", 4.0), &samples);
        assert_eq!(fails(&f2), vec!["Handles or open files grow"]);
    }

    #[test]
    fn the_engines_and_drivers_residuals_warn_and_termpapers_heap_fails() {
        // On Linux: Termpaper's own process and a WebKit network process grow 10 MB an hour.
        let linux = |m: f64, procs: &mut Vec<Proc>| {
            procs[0].private_mb = Some(80.0 + m / 6.0);
            procs.push(proc(
                900,
                "WebKitNetworkProcess",
                "webview",
                10.0 + m / 6.0,
                30,
            ));
        };
        let samples = run(4.0, |m, procs, _| linux(m, procs));
        let mut on_linux = info("finished", 4.0);
        on_linux.os = "linux".into();
        let a = analyse(&on_linux, &samples);
        assert!(fails(&a).is_empty(), "{:?}", a.findings);
        let warned: Vec<&str> = a
            .findings
            .iter()
            .filter(|f| f.severity == Severity::Warn)
            .map(|f| f.what.as_str())
            .collect();
        assert!(
            warned
                .iter()
                .any(|w| w.starts_with("Memory growth in termpaper")
                    && w.contains("a known residual")),
            "{warned:?}"
        );
        assert!(
            warned
                .iter()
                .any(|w| w.starts_with("Memory growth in WebKitNetworkProcess")),
            "{warned:?}"
        );
        // Its malloc heap growing as much fails.
        let mut heap = run(4.0, |m, procs, _| linux(m, procs));
        for s in &mut heap {
            s.termpaper_heap_mb = Some(20.0 + s.elapsed_min / 6.0);
        }
        assert_eq!(
            fails(&analyse(&on_linux, &heap)),
            vec!["Termpaper's malloc heap grows"]
        );
        // On Windows Termpaper's own process is no residual.
        let b = analyse(&info("finished", 4.0), &samples);
        // (Its pages' growth there is judged by the recycle bound: the_macs_pages_warn_on_growth...)
        assert!(
            fails(&b)
                .iter()
                .any(|f| f.starts_with("Memory growth in termpaper")),
            "{:?}",
            b.findings
        );
    }

    #[test]
    fn the_macs_pages_warn_on_growth_and_fail_past_the_recycle_threshold_or_the_ceiling() {
        let mac = |mb: &dyn Fn(f64) -> f64| {
            let samples = run(4.0, |m, procs, _| {
                procs.push(Proc {
                    name: "com.apple.WebKit.WebContent".into(),
                    ..proc(700, "com.apple.WebKit.WebContent", "webview", mb(m), 30)
                });
            });
            let mut i = info("finished", 4.0);
            i.os = "macos".into();
            analyse(&i, &samples)
        };
        // Growing 60 MB an hour, under the threshold: a warning, and left out of the total too.
        let growing = mac(&|m| 300.0 + m);
        let f = fails(&growing);
        assert!(!f.contains(&"Steady memory growth"), "{f:?}");
        assert!(
            !f.iter()
                .any(|w| w.contains("pages' processes") || w.contains("page's process")),
            "{f:?}"
        );
        assert!(growing
            .findings
            .iter()
            .any(|x| x.severity == Severity::Warn
                && x.what.contains("bounded here by page recycling")));
        // Windows' the same way.
        let win = run(4.0, |m, procs, _| {
            procs[1].kind = Some("renderer".into());
            procs[1].private_mb = Some(300.0 + m);
        });
        let w = analyse(&info("finished", 4.0), &win);
        assert!(
            !fails(&w)
                .iter()
                .any(|f| f.contains("pages' processes") || *f == "Steady memory growth"),
            "{:?}",
            w.findings
        );
        // WSL's the same way, its threshold Linux's 768 MB; native Linux (perfbox) still fails on the trend.
        let linux = |os: &str, mb: &dyn Fn(f64) -> f64| {
            let samples = run(4.0, |m, procs, _| {
                procs.push(Proc {
                    name: "WebKitWebProcess".into(),
                    ..proc(700, "WebKitWebProcess", "webview", mb(m), 30)
                });
            });
            let mut i = info("finished", 4.0);
            i.os = os.into();
            analyse(&i, &samples)
        };
        let wsl = linux("linux, WSL", &|m| 300.0 + m);
        let f = fails(&wsl);
        assert!(
            !f.iter()
                .any(|w| w.contains("pages' processes") || *w == "Steady memory growth"),
            "{:?}",
            wsl.findings
        );
        let wsl_kept = linux("linux, WSL", &|m| if m >= 60.0 { 800.0 } else { 300.0 });
        assert!(
            fails(&wsl_kept)
                .iter()
                .any(|w| w.starts_with("A page's process past its recycle threshold")),
            "{:?}",
            wsl_kept.findings
        );
        let native = linux("linux", &|m| 300.0 + m);
        assert!(
            fails(&native)
                .iter()
                .any(|w| w.contains("pages' processes")),
            "{:?}",
            native.findings
        );
        // Past the threshold for over half an hour: not recycled.
        let kept = mac(&|m| if m >= 60.0 { 1100.0 } else { 300.0 });
        assert!(
            fails(&kept)
                .iter()
                .any(|w| w.starts_with("A page's process past its recycle threshold")),
            "{:?}",
            kept.findings
        );
        // Past it for 20 minutes, then a new, small process (recycled): passes.
        let recycled = run(4.0, |m, procs, _| {
            let (pid, mb) = if (60.0..80.0).contains(&m) {
                (700, 1100.0)
            } else if m >= 80.0 {
                (701, 300.0)
            } else {
                (700, 300.0)
            };
            procs.push(proc(pid, "com.apple.WebKit.WebContent", "webview", mb, 30));
        });
        let mut i = info("finished", 4.0);
        i.os = "macos".into();
        let r = analyse(&i, &recycled);
        assert!(
            !fails(&r).iter().any(|w| w.contains("page's process")),
            "{:?}",
            r.findings
        );
        // Past the ceiling at all.
        let huge = mac(&|m| {
            if (m - 120.0).abs() < 1.0 {
                2100.0
            } else {
                300.0
            }
        });
        assert!(
            fails(&huge)
                .iter()
                .any(|w| w.starts_with("A page's process past the hard ceiling")),
            "{:?}",
            huge.findings
        );
    }

    #[test]
    fn cpu_high_while_idle_fails_and_a_spike_only_warns() {
        let high = run(3.0, |_, _, idle| *idle = 25.0);
        let a = analyse(&info("finished", 3.0), &high);
        assert_eq!(
            fails(&a),
            vec!["Termpaper's CPU is high while its windows are idle"]
        );
        // One reading in an hour at 60%: a warning.
        let spike = run(3.0, |m, _, idle| {
            *idle = if (m - 95.0).abs() < 1.0 { 60.0 } else { 2.0 }
        });
        let b = analyse(&info("finished", 3.0), &spike);
        assert!(b.passed, "{:?}", b.findings);
        assert!(
            b.findings
                .iter()
                .any(|f| f.what == "A spike of CPU while idle" && f.evidence.contains("1:35")),
            "{:?}",
            b.findings
        );
        // Risen and staying there at the end.
        let risen = run(3.0, |m, _, idle| {
            *idle = if m >= 165.0 { 30.0 } else { 2.0 }
        });
        assert_eq!(
            fails(&analyse(&info("finished", 3.0), &risen)),
            vec!["Termpaper's CPU while idle has risen and stays high"]
        );
    }

    #[test]
    fn a_crash_or_a_hang_fails_with_its_time_and_the_last_samples() {
        let mut samples = run(1.5, |_, _, _| {});
        let mut crashed = info("crashed", 1.5);
        crashed.reason = Some("Termpaper exited (code 3)".into());
        crashed.ended = Some("2026-11-11T01:30:00.000Z".into());
        let a = analyse(&crashed, &samples);
        assert_eq!(fails(&a), vec!["Termpaper crashed at 1:30"]);
        let text = report(&crashed, &samples, &a, "now");
        assert!(text.contains("## The crash and the last samples"), "{text}");
        assert!(text.contains("Termpaper exited (code 3)"));
        assert!(text.contains("| 1:30 |"), "{text}");
        let mut hung = info("hung", 1.5);
        hung.reason = Some("window termpaper-2's page did not answer for 180 s".into());
        samples.push(Sample {
            kind: "hang".into(),
            elapsed_min: 91.0,
            ..samples.last().unwrap().clone()
        });
        let b = analyse(&hung, &samples);
        assert_eq!(fails(&b), vec!["Termpaper hung at 1:30"]);
        assert!(report(&hung, &samples, &b, "now").contains("## The hang and the last samples"));
    }

    #[test]
    fn an_early_stop_reports_what_was_collected() {
        let samples = run(0.5, |_, _, _| {});
        let mut stopped = info("stopped", 0.5);
        stopped.reason = Some("Finish, in the harness's window".into());
        let a = analyse(&stopped, &samples);
        assert!(a.passed);
        assert!(a.findings.iter().any(|f| f.severity == Severity::Info
            && f.what == "Stopped early at 0:30: the results collected so far"));
        let text = report(&stopped, &samples, &a, "now");
        assert!(text.contains("state:** stopped early"), "{text}");
        assert!(text.contains("| 0:30 | interval |"), "{text}");
    }

    #[test]
    fn a_loop_failing_most_cycles_fails_and_a_few_failures_warn() {
        let samples = run(2.0, |_, _, _| {});
        let mut i = info("finished", 2.0);
        i.loops[0].ok = 3;
        i.loops[0].failed = 40;
        i.loops[0].errors = vec![ErrorCount {
            message: "pane.waitFor: timed out".into(),
            count: 40,
            first_min: 1.0,
            last_min: 119.0,
        }];
        assert_eq!(
            fails(&analyse(&i, &samples)),
            vec!["Window 1: the self test: most of its cycles failed"]
        );
        i.loops[0].ok = 97;
        i.loops[0].failed = 3;
        let a = analyse(&i, &samples);
        assert!(a.passed);
        assert!(a
            .findings
            .iter()
            .any(|f| f.severity == Severity::Warn && f.what.contains("3 of 100 cycles failed")));
    }

    #[test]
    fn a_single_step_in_memory_is_not_steady_growth() {
        // 12 hours flat, one step of 120 MB in a web view's process (a pool grown once), 11 hours flat.
        let samples = run(24.0, |m, procs, _| {
            procs[1].private_mb =
                Some(300.0 + if m >= 12.0 * 60.0 { 120.0 } else { 0.0 } + wobble(m))
        });
        let a = analyse(&info("finished", 24.0), &samples);
        assert!(a.passed, "{:?}", a.findings);
        // A slope of 150 MB over the day (over the 5 MB/h limit) fails.
        let leak = run(24.0, |m, procs, _| {
            procs[1].private_mb = Some(300.0 + 150.0 * m / (24.0 * 60.0) + wobble(m))
        });
        assert!(fails(&analyse(&info("finished", 24.0), &leak))
            .iter()
            .any(|f| f.starts_with("Memory growth in msedgewebview2.exe 11")));
    }

    #[test]
    fn a_loop_that_breaks_late_fails_though_most_of_its_cycles_passed() {
        // Window 1 passes for 3 hours, then fails every cycle for the last 40 minutes.
        let mut samples = run(3.0 + 40.0 / 60.0, |_, _, _| {});
        for s in &mut samples {
            let m = s.elapsed_min;
            let ok = (m.min(180.0) * 2.0) as u64;
            let failed = ((m - 180.0).max(0.0) * 2.0) as u64;
            s.cycles.insert("selftest".into(), Cycles { ok, failed });
        }
        let mut i = info("finished", 3.0 + 40.0 / 60.0);
        i.loops[0].ok = 360;
        i.loops[0].failed = 80;
        let f = analyse(&i, &samples);
        assert_eq!(
            fails(&f),
            vec!["Window 1: the self test: no cycle passed in the last 30 minutes"],
            "{:?}",
            f.findings
        );
        // Passing again in the last half hour: a warning for the failures only.
        samples
            .last_mut()
            .unwrap()
            .cycles
            .get_mut("selftest")
            .unwrap()
            .ok += 1;
        assert!(analyse(&i, &samples).passed);
    }

    #[test]
    fn a_sample_with_no_web_view_process_fails_and_each_sample_names_them() {
        let mut samples = run(2.0, |_, _, _| {});
        let text = report(
            &info("finished", 2.0),
            &samples,
            &analyse(&info("finished", 2.0), &samples),
            "now",
        );
        assert!(text.contains("| msedgewebview2 x2 |"), "{text}");
        // The Mac's services missed: Termpaper, its shells, no WebContent.
        for s in &mut samples {
            s.procs.retain(|p| p.role != "webview");
        }
        let a = analyse(&info("finished", 2.0), &samples);
        assert_eq!(
            fails(&a),
            vec!["The sampler found none of Termpaper's web view processes"]
        );
        assert!(report(&info("finished", 2.0), &samples, &a, "now").contains("| none |"));
        let mut mac = samples[3].clone();
        mac.procs
            .push(proc(30, "com.apple.WebKit.WebContent", "webview", 90.0, 40));
        mac.procs
            .push(proc(31, "com.apple.WebKit.WebContent", "webview", 80.0, 40));
        mac.procs
            .push(proc(32, "com.apple.WebKit.GPU", "webview", 60.0, 40));
        assert_eq!(web_views(&mac), "GPU x1, WebContent x2");
    }

    #[test]
    fn busy_samples_are_shown_but_left_out_of_the_trends() {
        // Every third sample taken mid-cycle, with window 2's tabs open: more processes and memory.
        let mut samples = run(4.0, |_, _, _| {});
        for (i, s) in samples.iter_mut().enumerate().skip(1) {
            if i % 3 == 0 && s.elapsed_min > 120.0 {
                s.quiet = false;
                for k in 0..6 {
                    s.procs
                        .push(proc(200 + k, "powershell.exe", "shell", 60.0, 500));
                }
            }
        }
        let a = analyse(&info("finished", 4.0), &samples);
        assert!(a.passed, "{:?}", a.findings);
        assert!(report(&info("finished", 4.0), &samples, &a, "now").contains("interval (busy)"));
    }

    #[test]
    fn theil_sen_ignores_a_spike() {
        let mut points: Vec<(f64, f64)> = (0..20).map(|i| (i as f64, 100.0)).collect();
        points[7].1 = 5000.0;
        assert_eq!(theil_sen(&points), 0.0);
        let rising: Vec<(f64, f64)> = (0..10).map(|i| (i as f64, 2.0 * i as f64)).collect();
        assert!((theil_sen(&rising) - 2.0).abs() < 1e-9);
    }

    #[test]
    fn the_logs_growth_counts_over_its_moves_aside() {
        let mb = 1048576u64;
        let sizes = [(0.0, mb / 2), (1.0, mb), (2.0, mb / 4), (3.0, mb * 3 / 4)];
        let written = log_written(sizes.into_iter());
        let got: Vec<f64> = written.iter().map(|(_, w)| *w).collect();
        assert_eq!(got, [0.0, 0.5, 0.75, 1.25]);
        assert_eq!(written[3].0, 3.0);
    }
}
