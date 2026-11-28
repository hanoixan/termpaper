//! A soak sample: what the platform's sampler (harness/soak/sample.ps1 on Windows, sample.py on Linux and
//! macOS) said of the system and of Termpaper's processes, with what the harness adds (when, whether the
//! windows' loops were parked, the log's size, each loop's cycles). One line of samples.jsonl each.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime};

/// One of the run's processes, as the sampler read it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proc {
    pub pid: u32,
    #[serde(default)]
    pub ppid: u32,
    pub name: String,
    /// CPU seconds since it started.
    #[serde(default)]
    pub cpu_s: f64,
    /// CPU over the sampler's span, percent of one core; none without a span.
    #[serde(default)]
    pub cpu_pct: Option<f64>,
    #[serde(default)]
    pub rss_mb: Option<f64>,
    /// Windows: private bytes; Linux: private pages (smaps_rollup); macOS: the footprint.
    #[serde(default)]
    pub private_mb: Option<f64>,
    /// Windows: handles; Linux and macOS: open files.
    #[serde(default)]
    pub handles: Option<u64>,
    #[serde(default)]
    pub threads: Option<u64>,
    /// main, webview, console, shell or other (`role`); the harness fills it in.
    #[serde(default)]
    pub role: String,
    /// What a web view's process is, where the sampler tells it (Windows: WebView2's --type, as
    /// renderer, gpu-process, utility, or browser).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct System {
    #[serde(default)]
    pub cores: u32,
    /// Busy, percent of all cores, over the sampler's span.
    #[serde(default)]
    pub cpu_pct: Option<f64>,
    #[serde(default)]
    pub mem_total_mb: f64,
    #[serde(default)]
    pub mem_available_mb: f64,
}

/// What a sampler prints.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Raw {
    #[serde(default)]
    pub sampler: String,
    /// Whether the root process (Termpaper) was there.
    pub root: bool,
    #[serde(default)]
    pub span: f64,
    pub system: System,
    #[serde(default)]
    pub procs: Vec<Proc>,
}

/// A loop's cycles so far.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cycles {
    pub ok: u64,
    pub failed: u64,
}

/// A window's renderer, as its page counts it (Termpaper's `renderer.health`, src/renderer-health.ts).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Renderer {
    /// WebGL contexts held now.
    pub webgl_contexts: f64,
    /// Contexts lost since the window's page started.
    pub context_losses: f64,
    /// Canvas pages running, and every live page (canvases and line feed content).
    pub canvas_pages: f64,
    pub live_pages: f64,
    /// Pages a program's content ever made in the window.
    pub pages_made: f64,
    /// Texture definitions, and the bytes of the canvases they are drawn from.
    pub textures: f64,
    pub texture_bytes: f64,
    /// The glyph atlases' pages and bytes.
    pub atlas_pages: f64,
    pub atlas_bytes: f64,
    /// Blob storage.
    pub blob_bytes: f64,
    /// Frozen stills, canvas and content together (the window's frozen budget).
    pub frozen_bytes: f64,
    /// The iframes and xterm terminals in the window's document (a leak hunt's counts).
    #[serde(default)]
    pub frames: f64,
    #[serde(default)]
    pub terminals: f64,
    /// The elements in the window's document, its scrollback's live content included (a leak hunt's count).
    #[serde(default)]
    pub nodes: f64,
}

/// A line of samples.jsonl.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    /// When (UTC, results::timestamp).
    pub t: String,
    /// Minutes since the run's start.
    pub elapsed_min: f64,
    /// baseline (before the loops), interval, final (at the end), crash or hang (the evidence).
    pub kind: String,
    /// Every loop was parked at its cycle's end for the reading: its CPU is the idle CPU.
    pub quiet: bool,
    pub system: System,
    pub procs: Vec<Proc>,
    /// termpaper.log's size.
    #[serde(default)]
    pub log_bytes: Option<u64>,
    /// Each loop's cycles so far, by its id.
    #[serde(default)]
    pub cycles: BTreeMap<String, Cycles>,
    /// Each loop's window's renderer, by the loop's id: read with the loops parked (none when it could
    /// not be read).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub renderer: BTreeMap<String, Renderer>,
    /// What Termpaper's own malloc holds in use, MB (its dev harness's app.heap: Linux and macOS; none
    /// elsewhere or unread).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub termpaper_heap_mb: Option<f64>,
}

/// The sums over a sample's processes (those of a role, or all).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Totals {
    pub count: f64,
    pub rss_mb: f64,
    pub private_mb: f64,
    pub handles: f64,
    pub threads: f64,
    /// Over the sampler's span, percent of one core (only the processes that have a reading).
    pub cpu_pct: f64,
}

impl Sample {
    pub fn totals(&self, role: Option<&str>) -> Totals {
        let mut t = Totals::default();
        for p in self
            .procs
            .iter()
            .filter(|p| role.is_none_or(|r| p.role == r))
        {
            t.count += 1.0;
            t.rss_mb += p.rss_mb.unwrap_or(0.0);
            // Private memory where the sampler reads it, else the resident set.
            t.private_mb += p.private_mb.or(p.rss_mb).unwrap_or(0.0);
            t.handles += p.handles.unwrap_or(0) as f64;
            t.threads += p.threads.unwrap_or(0) as f64;
            t.cpu_pct += p.cpu_pct.unwrap_or(0.0);
        }
        t
    }

    /// Whether the sampler read handles (or open files) here.
    pub fn has_handles(&self) -> bool {
        self.procs.iter().any(|p| p.handles.is_some())
    }

    pub fn has_threads(&self) -> bool {
        self.procs.iter().any(|p| p.threads.is_some())
    }
}

/// What a process is in the run, by its name: Termpaper itself (the sampler's root), its web views'
/// processes, the pseudo console, a shell, or what a shell runs.
pub fn role(name: &str, root: bool) -> &'static str {
    if root {
        return "main";
    }
    let n = name.to_ascii_lowercase();
    let n = n.strip_suffix(".exe").unwrap_or(&n);
    if n.starts_with("msedgewebview2")
        || n.starts_with("webkit")
        || n.starts_with("com.apple.webkit")
    {
        "webview"
    } else if n == "openconsole" || n == "conhost" {
        "console"
    } else if matches!(
        n,
        "powershell"
            | "pwsh"
            | "cmd"
            | "bash"
            | "zsh"
            | "sh"
            | "dash"
            | "fish"
            | "wsl"
            | "wslhost"
            | "login"
    ) {
        "shell"
    } else {
        "other"
    }
}

/// The roles, in the order the report shows them.
pub const ROLES: [&str; 5] = ["main", "webview", "console", "shell", "other"];

/// A sampler's line read, each process given its role (the first is the root, `pid`).
pub fn parse(text: &str, pid: u32) -> Result<Raw, String> {
    let line = text
        .lines()
        .rev()
        .find(|l| l.trim_start().starts_with('{'))
        .ok_or_else(|| format!("the sampler printed no sample: {}", text.trim()))?;
    let mut raw: Raw = serde_json::from_str(line).map_err(|e| format!("the sample: {e}"))?;
    for p in &mut raw.procs {
        p.role = role(&p.name, p.pid == pid).to_string();
    }
    Ok(raw)
}

/// The command that samples the run of `pid` over `span` seconds, with the sampler in `dir`
/// (harness/soak): PowerShell on Windows (no console window of its own), python3 elsewhere.
/// `started`: when the harness started Termpaper, so that after a crash, on Windows, only what was started
/// since is taken as what is left of its run (a process can still name a long-gone one of that id).
pub fn command(dir: &Path, pid: u32, span: f64, started: Option<SystemTime>) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        /// CREATE_NO_WINDOW: a console program started by this GUI one opens no window, which could take
        /// the focus.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut c = crate::spawn::helper("powershell.exe");
        c.args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(dir.join("sample.ps1"))
        .arg("-RootPid")
        .arg(pid.to_string())
        .arg("-Span")
        .arg(format!("{span}"))
        .creation_flags(CREATE_NO_WINDOW);
        if let Some(secs) = started.and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()) {
            c.arg("-RootStarted").arg(secs.as_secs().to_string());
        }
        c
    }
    #[cfg(not(windows))]
    {
        let _ = started;
        // A LaunchServices start (the Mac) has a bare PATH: python3 by its usual place first.
        let python = [
            "/usr/bin/python3",
            "/usr/local/bin/python3",
            "/opt/homebrew/bin/python3",
        ]
        .into_iter()
        .find(|p| Path::new(p).is_file())
        .unwrap_or("python3");
        let mut c = crate::spawn::helper(python);
        c.arg("-I")
            .arg(dir.join("sample.py"))
            .arg("--pid")
            .arg(pid.to_string())
            .arg("--span")
            .arg(format!("{span}"));
        c
    }
}

/// Runs the sampler, waiting up to `timeout` for it: what it read.
pub fn take(
    dir: &Path,
    pid: u32,
    span: f64,
    started: Option<SystemTime>,
    timeout: Duration,
) -> Result<Raw, String> {
    let mut child = command(dir, pid, span, started)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("the sampler did not start: {e}"))?;
    // Both pipes read while it runs, so that a full pipe never holds it up.
    let read = |pipe: Option<Box<dyn std::io::Read + Send>>| {
        std::thread::spawn(move || {
            let mut text = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut text);
            }
            String::from_utf8_lossy(&text).into_owned()
        })
    };
    let out = read(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn std::io::Read + Send>),
    );
    let err = read(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn std::io::Read + Send>),
    );
    let until = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() >= until => {
                // The sampler is this harness's own child, stopped through its own handle.
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("the sampler took over {} s", timeout.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(e.to_string()),
        }
    }
    let text = out.join().unwrap_or_default();
    let errors = err.join().unwrap_or_default();
    parse(&text, pid).map_err(|e| {
        format!(
            "{e} ({})",
            errors.trim().chars().take(400).collect::<String>()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_process_has_its_role() {
        assert_eq!(role("termpaper.exe", true), "main");
        assert_eq!(role("msedgewebview2.exe", false), "webview");
        assert_eq!(role("WebKitWebProcess", false), "webview");
        assert_eq!(role("com.apple.WebKit.WebContent", false), "webview");
        assert_eq!(role("OpenConsole.exe", false), "console");
        assert_eq!(role("powershell.exe", false), "shell");
        assert_eq!(role("bash", false), "shell");
        assert_eq!(role("less.exe", false), "other");
    }

    #[test]
    fn a_samplers_line_is_read_and_its_root_is_main() {
        let text = "a warning\n{\"sampler\":\"windows\",\"root\":true,\"span\":10.1,\"system\":{\"cores\":8,\"cpuPct\":3.5,\"memTotalMb\":16000,\"memAvailableMb\":8000},\
            \"procs\":[{\"pid\":7,\"ppid\":1,\"name\":\"termpaper.exe\",\"cpuS\":2.5,\"cpuPct\":1.0,\"rssMb\":100,\"privateMb\":80,\"handles\":500,\"threads\":30},\
            {\"pid\":9,\"ppid\":7,\"name\":\"bash\",\"cpuS\":0.1,\"cpuPct\":null,\"rssMb\":4,\"privateMb\":null,\"handles\":null,\"threads\":1}]}\n";
        let raw = parse(text, 7).unwrap();
        assert!(raw.root);
        assert_eq!(raw.procs[0].role, "main");
        assert_eq!(raw.procs[1].role, "shell");
        let sample = Sample {
            procs: raw.procs,
            ..Sample::default()
        };
        let all = sample.totals(None);
        assert_eq!(
            (all.count, all.rss_mb, all.private_mb, all.handles),
            (2.0, 104.0, 84.0, 500.0)
        );
        assert_eq!(sample.totals(Some("main")).private_mb, 80.0);
        assert!(parse("nothing", 7).unwrap_err().contains("no sample"));
    }

    /// sample.py's rule for the Mac's WebKit services, on made-up pids (wherever there is a python).
    #[test]
    fn the_macs_webkit_services_are_the_runs_by_their_responsible_process() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../soak");
        for python in ["python3", "python"] {
            if let Ok(out) = crate::spawn::helper(python)
                .arg("-I")
                .arg(dir.join("sample.py"))
                .arg("--check")
                .output()
            {
                let err = String::from_utf8_lossy(&out.stderr);
                // A rule broken fails; a python that is not one (a shortcut to a store) is passed over.
                assert!(!err.contains("AssertionError"), "{err}");
                if out.status.success() {
                    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "ok");
                    return;
                }
            }
        }
        eprintln!("skipped: no python");
    }

    /// The sampler of this platform, on this test's own process: it is read, with its memory.
    #[test]
    fn the_platforms_sampler_reads_a_process() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../soak");
        let pid = std::process::id();
        match take(&dir, pid, 0.5, None, Duration::from_secs(60)) {
            Ok(raw) => {
                assert!(raw.root, "{raw:?}");
                assert_eq!(raw.procs[0].pid, pid);
                assert_eq!(raw.procs[0].role, "main");
                assert!(raw.procs[0].rss_mb.unwrap_or(0.0) > 0.0, "{raw:?}");
                assert!(raw.system.mem_total_mb > 0.0);
            }
            // No python3 or PowerShell on the machine running the tests: nothing to say of the sampler.
            Err(e) if e.contains("did not start") => eprintln!("skipped: {e}"),
            Err(e) => panic!("{e}"),
        }
    }
}
