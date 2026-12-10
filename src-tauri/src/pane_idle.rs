//! Whether a pane's shell is idle at its prompt, for page recycling (recycle.rs): a recycle ends every
//! session of its window and starts new shells, so it must never end a running program (the ruling of
//! 2026-11-17). A pane is idle when:
//!
//! - the shell has reported a prompt since the last line was entered (`Prompts`: Termpaper's own prompt
//!   marks in its output, after the last Enter written to it), or no line was ever entered; and
//! - the shell has no child processes (Windows: by the process list, through the launchers and console
//!   hosts a shell starts under; Linux by /proc; macOS by proc_listchildpids), and on POSIX its
//!   terminal's foreground process group is the shell's own.
//!
//! WSL's Linux processes are not seen from Windows, so a WSL pane is idle only on its bash's prompt
//! report. An ssh session, a REPL, a full-screen program or any other program is busy by one rule or the
//! other.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// One order for every pane's Enters and prompts (a later event has a larger number).
static ORDER: AtomicU64 = AtomicU64::new(1);

/// The marks that say a shell is at its prompt, in its output. On Windows only OSC 9;9, the one
/// Termpaper's own prompt hooks print for every shell there (PowerShell, cmd, Git Bash, WSL's bash):
/// a remote shell over ssh in WSL that prints OSC 7 or OSC 133 at its prompt is no local prompt. On
/// Linux and macOS OSC 7 (bash's and zsh's hooks), OSC 9;9 and OSC 133;A (a user's own integration).
#[cfg(windows)]
const MARKS: &[&[u8]] = &[b"\x1b]9;9;"];
#[cfg(not(windows))]
const MARKS: &[&[u8]] = &[b"\x1b]7;", b"\x1b]9;9;", b"\x1b]133;A"];

/// A pane's last Enter and last prompt mark, in `ORDER`.
#[derive(Default)]
pub struct Prompts {
    entered: AtomicU64,
    prompted: AtomicU64,
    /// The end of the last read, which may hold the start of a mark.
    tail: Mutex<Vec<u8>>,
}

impl Prompts {
    /// Input written to the shell: a line ends with it when it holds CR or LF.
    pub fn input(&self, data: &[u8]) {
        if data.iter().any(|&b| b == b'\r' || b == b'\n') {
            self.entered
                .store(ORDER.fetch_add(1, Ordering::SeqCst), Ordering::SeqCst);
        }
    }

    /// Output read from the shell.
    pub fn output(&self, data: &[u8]) {
        let keep = MARKS.iter().map(|m| m.len()).max().unwrap_or(1) - 1;
        let mut tail = self.tail.lock().unwrap_or_else(|p| p.into_inner());
        let mut seen = std::mem::take(&mut *tail);
        seen.extend_from_slice(data);
        let found = has_mark(&seen);
        *tail = seen[seen.len().saturating_sub(keep)..].to_vec();
        if found {
            self.prompted
                .store(ORDER.fetch_add(1, Ordering::SeqCst), Ordering::SeqCst);
        }
    }

    /// Whether the shell is at its prompt: no line entered since its last prompt mark (or ever).
    pub fn at_prompt(&self) -> bool {
        at_prompt(
            self.entered.load(Ordering::SeqCst),
            self.prompted.load(Ordering::SeqCst),
        )
    }
}

fn has_mark(data: &[u8]) -> bool {
    MARKS.iter().any(|m| data.windows(m.len()).any(|w| w == *m))
}

/// The rule for the prompt: idle when nothing was entered, or a prompt came after the last Enter.
pub fn at_prompt(entered: u64, prompted: u64) -> bool {
    entered == 0 || prompted > entered
}

/// What a pane is seen doing, for `busy_because`.
#[derive(Debug, Default, Clone)]
pub struct Seen {
    /// The shell is at its prompt (`Prompts::at_prompt`).
    pub at_prompt: bool,
    /// The names of the shell's child processes (none counted for a launcher or console host).
    pub children: Vec<String>,
    /// POSIX: the terminal's foreground process group is not the shell's.
    pub foreground_not_the_shell: bool,
}

/// Why the pane is busy, or None when its window may be recycled.
pub fn busy_because(seen: &Seen) -> Option<String> {
    if seen.foreground_not_the_shell {
        return Some("a program holds its terminal".into());
    }
    if !seen.children.is_empty() {
        return Some(format!("{} running", seen.children.join(", ")));
    }
    if !seen.at_prompt {
        return Some("a command has not come back to the prompt".into());
    }
    None
}

/// Whether a child named `name` (Windows) is part of how the shell runs, not something it runs: a console
/// host, the shell's own image again (Git for Windows' bin\bash.exe starts usr\bin\bash.exe), or WSL's
/// own processes (a WSL pane is judged by its prompt alone).
#[cfg_attr(not(windows), allow(dead_code))]
fn part_of_the_shell(name: &str, shell: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == shell.to_ascii_lowercase()
        || crate::conpty_host::is_console_host(name)
        || matches!(n.as_str(), "wsl.exe" | "wslhost.exe" | "wslrelay.exe")
}

/// The programs shell `pid` runs: its children, through the processes that are part of the shell.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn children_in(all: &[(u32, u32, String)], pid: u32) -> Vec<String> {
    let shell = all
        .iter()
        .find(|(p, _, _)| *p == pid)
        .map(|(_, _, n)| n.clone())
        .unwrap_or_default();
    let mut out = Vec::new();
    let mut parents = vec![pid];
    let mut seen = vec![pid];
    while let Some(parent) = parents.pop() {
        for (p, pp, name) in all {
            if *pp != parent || seen.contains(p) || *p == parent {
                continue;
            }
            seen.push(*p);
            if part_of_the_shell(name, &shell) {
                parents.push(*p);
            } else {
                out.push(name.clone());
            }
        }
    }
    out
}

/// Shell `pid`'s child processes, by name.
#[cfg(windows)]
pub fn children(pid: u32) -> Vec<String> {
    children_in(&crate::conpty_host::processes(), pid)
}

/// One process as `/proc/<pid>/stat` has it: its name (comm), parent and start time (clock ticks
/// after boot).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, PartialEq)]
pub struct ProcStat {
    pub pid: u32,
    pub comm: String,
    pub ppid: u32,
    pub started: u64,
}

/// A `/proc/<pid>/stat` line read: `pid (comm) state ppid ...`, comm possibly holding spaces and
/// parentheses, so the fields are read after its last ')'. None for a line not of that shape.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_stat(pid: u32, stat: &str) -> Option<ProcStat> {
    let (open, close) = (stat.find('(')?, stat.rfind(')')?);
    let fields: Vec<&str> = stat.get(close + 1..)?.split_whitespace().collect();
    // After comm: state (field 3), ppid (4), ... starttime (22).
    Some(ProcStat {
        pid,
        comm: stat.get(open + 1..close)?.to_string(),
        ppid: fields.get(1)?.parse().ok()?,
        started: fields.get(19)?.parse().ok()?,
    })
}

/// Every process in /proc that could be read.
#[cfg(target_os = "linux")]
pub fn processes() -> Vec<ProcStat> {
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    dir.filter_map(|e| e.ok()?.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| {
            parse_stat(
                pid,
                &std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?,
            )
        })
        .collect()
}

#[cfg(target_os = "linux")]
pub fn children(pid: u32) -> Vec<String> {
    processes()
        .into_iter()
        .filter(|p| p.ppid == pid)
        .map(|p| p.comm)
        .collect()
}

#[cfg(target_os = "macos")]
pub fn children(pid: u32) -> Vec<String> {
    let mut pids = vec![0 as libc::pid_t; 256];
    // SAFETY: the buffer and the byte size given match; the call writes at most that much.
    let bytes = unsafe {
        libc::proc_listchildpids(
            pid as libc::pid_t,
            pids.as_mut_ptr() as *mut libc::c_void,
            (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int,
        )
    };
    // It answers a count of pids on macOS (the header says bytes; both are read the same way here).
    let n = (bytes.max(0) as usize).min(pids.len());
    pids[..n]
        .iter()
        .filter(|&&p| p > 0)
        .map(|&p| {
            let mut name = [0u8; 256];
            // SAFETY: the buffer and its length match; the call writes at most that many bytes.
            let len = unsafe {
                libc::proc_name(p, name.as_mut_ptr() as *mut libc::c_void, name.len() as u32)
            };
            if len > 0 {
                String::from_utf8_lossy(&name[..(len as usize).min(name.len())]).into_owned()
            } else {
                format!("pid {p}")
            }
        })
        .collect()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub fn children(_pid: u32) -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stat_line_is_read_after_the_names_last_parenthesis() {
        let fields = (4..=22)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(" ");
        let line = format!("42 (a (b) c) S {fields}");
        let st = parse_stat(42, &line).expect("parses");
        assert_eq!(st.comm, "a (b) c");
        // Field 4 is ppid, field 22 the start time; the test writes each field's own number.
        assert_eq!((st.ppid, st.started), (4, 22));
        assert_eq!(parse_stat(1, "1 (short) S 0"), None);
        assert_eq!(parse_stat(1, "no parentheses"), None);
    }

    /// A pane whose terminal's foreground group is not known (the Flatpak's host shell before its
    /// watcher has seen it, or a group the sandbox cannot read): judged by its programs and its prompt.
    #[test]
    fn a_pane_of_unknown_foreground_is_judged_by_its_programs_and_its_prompt() {
        let seen = |at_prompt: bool, children: &[&str]| Seen {
            at_prompt,
            children: children.iter().map(|c| c.to_string()).collect(),
            foreground_not_the_shell: false,
        };
        assert_eq!(busy_because(&seen(true, &[])), None);
        assert_eq!(
            busy_because(&seen(true, &["vim"])).as_deref(),
            Some("vim running")
        );
        assert!(busy_because(&seen(false, &[])).is_some());
    }

    #[cfg(windows)]
    const PROMPT: &[u8] = b"\x1b]9;9;C:\\x\x1b\\PS C:\\x> ";
    #[cfg(not(windows))]
    const PROMPT: &[u8] = b"\x1b]7;file://h/x\x1b\\$ ";

    fn idle(p: &Prompts) -> Option<String> {
        busy_because(&Seen {
            at_prompt: p.at_prompt(),
            ..Seen::default()
        })
    }

    #[test]
    fn a_pane_is_idle_only_at_its_prompt_with_nothing_running() {
        // No command ever run: idle, prompt or not.
        let p = Prompts::default();
        assert_eq!(idle(&p), None);
        p.output(PROMPT);
        assert_eq!(idle(&p), None);
        // A command entered (sleep 600): busy until the next prompt.
        p.input(b"sleep 600\r");
        assert!(idle(&p).is_some());
        p.output(b"still going\r\n");
        assert!(idle(&p).is_some());
        p.output(PROMPT);
        assert_eq!(idle(&p), None);
        // A mark split across two reads still counts.
        p.input(b"\r");
        let (a, b) = PROMPT.split_at(2);
        p.output(a);
        assert!(idle(&p).is_some());
        p.output(b);
        assert_eq!(idle(&p), None);
        // Typing without Enter is no command.
        p.input(b"ls -l");
        assert_eq!(idle(&p), None);
    }

    #[test]
    fn a_remote_prompt_or_a_program_counts_as_busy() {
        // ssh in a WSL pane: the remote shell's OSC 7 and OSC 133 are no prompt of the local one, on Windows.
        let p = Prompts::default();
        p.output(PROMPT);
        p.input(b"ssh box\r");
        p.output(b"\x1b]133;A\x07\x1b]7;file://box/home\x1b\\box$ ");
        #[cfg(windows)]
        assert!(idle(&p).is_some());
        // A program running under the shell (ssh, a REPL, sleep): busy whatever the prompt.
        let running = Seen {
            at_prompt: true,
            children: vec!["ssh".into()],
            foreground_not_the_shell: false,
        };
        assert_eq!(busy_because(&running).as_deref(), Some("ssh running"));
        // A full-screen program, or any, holding the terminal (POSIX).
        let holding = Seen {
            at_prompt: true,
            foreground_not_the_shell: true,
            ..Seen::default()
        };
        assert!(busy_because(&holding).is_some());
        assert_eq!(
            busy_because(&Seen {
                at_prompt: true,
                ..Seen::default()
            }),
            None
        );
    }

    #[test]
    fn a_shells_children_are_what_it_runs_not_how_it_runs() {
        let all = vec![
            (10, 1, "bash.exe".to_string()),   // Git for Windows' launcher
            (11, 10, "bash.exe".to_string()),  // the bash it starts
            (12, 11, "sleep.exe".to_string()), // what the user runs
            (20, 1, "wsl.exe".to_string()),    // a WSL pane
            (21, 20, "wsl.exe".to_string()),
            (22, 20, "conhost.exe".to_string()),
            (30, 1, "pwsh.exe".to_string()), // PowerShell, idle
            (40, 1, "pwsh.exe".to_string()), // PowerShell running python
            (41, 40, "python.exe".to_string()),
            (42, 41, "python.exe".to_string()),
        ];
        assert_eq!(children_in(&all, 10), vec!["sleep.exe"]);
        assert!(children_in(&all, 20).is_empty());
        assert!(children_in(&all, 30).is_empty());
        assert_eq!(children_in(&all, 40), vec!["python.exe"]);
    }
}
