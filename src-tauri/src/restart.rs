//! A restart that keeps the shells (an update, a restart the app asks for): this run hands its windows
//! and their shells to the next.
//!
//! The old run has every window park (as a recycle does: tab-manager.ts `parkWindow`), takes every
//! parked session out of its session manager, and cuts its reader (`Flow::cut`: no read after it, so
//! what the shell writes from then on waits in its pty for the next reader). What it hands on
//! (`HandOver`) is each parked window (its id and payload, each pane's buffer at the moment its output
//! was held), and each session: what its output held since then (and its exit, if it came), its size,
//! and the handles or file descriptor that are it.
//!
//! - Windows (holder.rs): no exec, so a holder, a copy of this program run as `termpaper --hold`, is
//!   given the handles (duplicated into it) and keeps reading the shells' output while no app runs, then
//!   gives everything to the next app, which takes it at its start (`holder::take`).
//! - Linux and macOS (`exec`): the app executes the new program in its own process: the pty masters
//!   survive (close-on-exec cleared on them alone), the shells stay its children, and the hand-over goes
//!   in a file the new image is told of (`RESUME_ENV`).
//!
//! The next run, before any window loads (`take_over`), makes each session again from what it was
//! given, its output held with what came meanwhile, and parks each window again under its id: the
//! windows the update marker brings back take them as a reloaded page takes a parked window, their
//! shells running on where they were.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::time::Duration;

use crate::session::{Owner, SessionManager};
use crate::tear_off::{self, TearOffs};

/// What one run hands the next.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HandOver {
    pub windows: Vec<ParkedWindow>,
    pub sessions: Vec<MovedSession>,
    /// How to start the app again (the holder's, when no app comes to take what it holds).
    #[serde(default)]
    pub relaunch: Option<Relaunch>,
    /// Windows: the job objects the sessions' consoles are in (conpty.rs `job`), in the numbers of the
    /// process that has them, so the next run keeps them and its consoles end with it if it crashes.
    #[serde(default)]
    pub jobs: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParkedWindow {
    pub window_id: String,
    pub payload: String,
    pub sessions: Vec<String>,
}

/// A session on its way: its output since its hold (Base64), its exit if it came, its size, and what it
/// is to the process that has it (`Handles`, in that process's numbers).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MovedSession {
    pub id: String,
    pub held: String,
    #[serde(default)]
    pub exited: bool,
    #[serde(default)]
    pub code: Option<u32>,
    pub cols: u16,
    pub rows: u16,
    #[serde(default)]
    pub history_token: Option<String>,
    #[serde(default)]
    pub handles: Option<Handles>,
}

/// A session's handles (Windows: its pseudo console's, its pipes' and its shell's process), or its pty
/// master and shell (POSIX).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Handles {
    #[serde(default)]
    pub signal: Option<u64>,
    #[serde(default)]
    pub reference: Option<u64>,
    #[serde(default)]
    pub host: Option<u64>,
    #[serde(default)]
    pub output: Option<u64>,
    #[serde(default)]
    pub input: Option<u64>,
    #[serde(default)]
    pub process: Option<u64>,
    #[serde(default)]
    pub fd: Option<i32>,
    #[serde(default)]
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Relaunch {
    pub exe: std::path::PathBuf,
    pub args: Vec<String>,
}

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}

/// How long a cut waits for a session's reader to stop.
const CUT_WAIT: Duration = Duration::from_secs(2);

/// The old run's side, once every window has parked (updates.rs `save_all` with the park): each parked
/// window and its sessions taken out of this run, every reader cut. The sessions are this run's no
/// more: nothing here ends them, and this run's exit does not either (they are out of the manager).
/// Their raw handles stay open in this process until it exits; the hand-over duplicates or inherits
/// them first.
pub fn collect(offers: &TearOffs, sessions: &SessionManager) -> HandOver {
    let mut hand = HandOver::default();
    for (window_id, payload, ids) in offers.take_parked() {
        for id in &ids {
            if let Some(moved) = sessions.take_moving(id, CUT_WAIT) {
                hand.sessions.push(moved);
            }
        }
        hand.windows.push(ParkedWindow {
            window_id,
            payload,
            sessions: ids,
        });
    }
    crate::applog::info(&format!(
        "restart: handing on {} window(s), {} session(s)",
        hand.windows.len(),
        hand.sessions.len()
    ));
    hand
}

/// A session's handles as this process has them (raw), for the hand-over.
#[cfg(windows)]
pub fn handles_of(pty: &crate::pty::PtySession) -> Option<Handles> {
    let parts = pty.console.as_ref()?.raw_parts()?;
    let raw = |h: std::os::windows::io::RawHandle| h as usize as u64;
    Some(Handles {
        signal: Some(raw(parts.signal)),
        reference: parts.reference.map(raw),
        host: Some(raw(parts.host)),
        output: Some(raw(parts.output)),
        input: parts.input.map(raw),
        process: Some(raw(parts.process)),
        ..Handles::default()
    })
}

#[cfg(unix)]
pub fn handles_of(pty: &crate::pty::PtySession) -> Option<Handles> {
    // A Flatpak pane's shell is the host's, which an exec cannot keep: it is not handed on.
    if pty.host_pane.is_some() {
        return None;
    }
    Some(Handles {
        fd: Some(pty.master.as_raw_fd()?),
        pid: pty.killer.pid(),
        ..Handles::default()
    })
}

/// The output and exit a session held, as handed on: its bytes (Base64) and its exit.
pub fn held_parts(held: Vec<crate::session::Out>) -> (String, bool, Option<u32>) {
    let mut bytes = Vec::new();
    let (mut exited, mut code) = (false, None);
    for out in held {
        match out {
            crate::session::Out::Data(d) => bytes.extend_from_slice(&d),
            crate::session::Out::Exit(c) => {
                exited = true;
                code = c;
            }
            _ => {}
        }
    }
    (b64().encode(bytes), exited, code)
}

/// The next run's side: every session made again (`make`: from its handles, in this process's numbers;
/// None if it cannot be), its output held, with what it held before; every window parked again under
/// its id, for its page. The sessions made.
pub fn rebuild(
    hand: HandOver,
    sessions: &SessionManager,
    offers: &TearOffs,
    make: impl Fn(&MovedSession) -> Option<crate::pty::PtySession>,
) -> usize {
    let mut made = 0;
    let mut live = std::collections::HashSet::new();
    for moved in &hand.sessions {
        if live.contains(&moved.id) {
            crate::applog::warn(&format!(
                "restart: session {} handed on twice: once taken",
                moved.id
            ));
            continue;
        }
        let held = b64().decode(&moved.held).unwrap_or_else(|e| {
            crate::applog::warn(&format!(
                "restart: session {}'s held output unread: {e}",
                moved.id
            ));
            Vec::new()
        });
        let owner = Owner::new("");
        owner.hold();
        if !held.is_empty() {
            owner.push_held(crate::session::Out::Data(held));
        }
        let session = if moved.exited { None } else { make(moved) };
        match session {
            Some(mut pty) => {
                pty.owner = owner;
                pty.history_token = moved.history_token.clone();
                sessions.insert(moved.id.clone(), pty);
                live.insert(moved.id.clone());
                made += 1;
            }
            None => {
                // Its shell ended on the way (or cannot be taken): its page shows its output and exit.
                owner.push_held(crate::session::Out::Exit(if moved.exited {
                    moved.code
                } else {
                    None
                }));
                sessions.insert_ended(moved.id.clone(), owner);
                live.insert(moved.id.clone());
            }
        }
    }
    for window in hand.windows {
        let ids: Vec<String> = window
            .sessions
            .into_iter()
            .filter(|id| live.contains(id))
            .collect();
        tear_off::park_window(
            offers,
            sessions,
            &window.window_id,
            window.payload,
            ids,
            tear_off::PARKED_WAIT,
        );
    }
    crate::applog::info(&format!("restart: took on {made} running session(s)"));
    made
}

/// The next run's start: what the last run handed on, if it did (a holder waiting on Windows; the file
/// an exec named elsewhere), made this run's. Before any window loads.
pub fn take_over(sessions: &SessionManager, offers: &TearOffs) {
    #[cfg(windows)]
    let hand = crate::holder::take();
    #[cfg(unix)]
    let hand = exec::take();
    let Some(hand) = hand else { return };
    #[cfg(windows)]
    rebuild(hand, sessions, offers, crate::holder::make_session);
    #[cfg(unix)]
    rebuild(hand, sessions, offers, exec::make_session);
}

/// Linux and macOS: the app executes the new program in its own process.
#[cfg(unix)]
pub mod exec {
    use super::*;
    use portable_pty::{Child, ChildKiller, ExitStatus, MasterPty, PtySize};
    use std::io::{Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::path::{Path, PathBuf};

    /// Names the hand-over's file in the new image's environment.
    pub const RESUME_ENV: &str = "TERMPAPER_RESUME";

    /// The hand-over written (0600, in the user's runtime or temporary folder), close-on-exec cleared
    /// on exactly the sessions' pty masters, and `exe` executed with `args` in this process, the file
    /// named in its environment. Returns only if the exec failed (the sessions are lost then: this run
    /// no longer has them).
    pub fn exec(hand: &HandOver, exe: &Path, args: &[String]) -> std::io::Error {
        let dir = std::env::var_os("XDG_RUNTIME_DIR")
            .map(PathBuf::from)
            .filter(|d| d.is_dir())
            .unwrap_or_else(std::env::temp_dir);
        let path = dir.join(format!("termpaper-resume-{}.json", std::process::id()));
        let text = match serde_json::to_string(hand) {
            Ok(t) => t,
            Err(e) => return std::io::Error::other(e),
        };
        let written = {
            use std::os::unix::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&path)
                .and_then(|mut f| f.write_all(text.as_bytes()))
        };
        if let Err(e) = written {
            return e;
        }
        for moved in &hand.sessions {
            if let Some(fd) = moved.handles.as_ref().and_then(|h| h.fd) {
                // SAFETY: fcntl on a raw descriptor reads and sets its flags only; a descriptor that
                // is not open makes F_GETFD fail, and nothing is set then.
                unsafe {
                    let flags = libc::fcntl(fd, libc::F_GETFD);
                    if flags >= 0 {
                        libc::fcntl(fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC);
                    }
                    // Blocking again: the session's own reading of it never set it otherwise, but a
                    // discard did (`discard_output`).
                    let fl = libc::fcntl(fd, libc::F_GETFL);
                    if fl >= 0 {
                        libc::fcntl(fd, libc::F_SETFL, fl & !libc::O_NONBLOCK);
                    }
                }
            }
        }
        crate::applog::info(&format!("restart: executing {}", exe.display()));
        use std::os::unix::process::CommandExt;
        let mut command = std::process::Command::new(exe);
        command.args(args).env(RESUME_ENV, &path);
        // A dev harness's run: the next image connects to the same harness.
        command.envs(crate::dev_harness::environment());
        // As a launcher starts it: not with the AppImage's own environment (appimage.rs).
        for (name, value) in crate::appimage::changes() {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
        let failed = command.exec();
        // Still here: no image will read the hand-over, which holds the sessions' numbers.
        if let Err(e) = std::fs::remove_file(&path) {
            crate::applog::warn(&format!("restart: {} stays: {e}", path.display()));
        }
        failed
    }

    /// What the run before this one (the same process) handed on, if it did: its file read and removed.
    pub fn take() -> Option<HandOver> {
        let path = PathBuf::from(std::env::var_os(RESUME_ENV)?);
        std::env::remove_var(RESUME_ENV);
        let text = std::fs::read_to_string(&path);
        if let Err(e) = std::fs::remove_file(&path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                crate::applog::warn(&format!("restart: the hand-over file stays: {e}"));
            }
        }
        let hand: HandOver = match text
            .map_err(|e| e.to_string())
            .and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string()))
        {
            Ok(h) => h,
            Err(e) => {
                crate::applog::warn(&format!("restart: the hand-over could not be read: {e}"));
                return None;
            }
        };
        let mut hand = hand;
        // A descriptor named twice would be owned (and closed) twice: only its first session keeps it.
        let mut seen = std::collections::HashSet::new();
        for moved in &mut hand.sessions {
            if let Some(h) = moved.handles.as_mut() {
                if h.fd.is_some_and(|fd| !seen.insert(fd)) {
                    crate::applog::warn(&format!(
                        "restart: session {}'s fd named twice: dropped",
                        moved.id
                    ));
                    h.fd = None;
                }
            }
        }
        // The masters are this process's; close-on-exec again, so the shells this run starts do not
        // inherit them.
        for moved in &hand.sessions {
            if let Some(fd) = moved.handles.as_ref().and_then(|h| h.fd) {
                // SAFETY: fcntl on a raw descriptor reads and sets its flags only; a descriptor that
                // is not open makes F_GETFD fail, and nothing is set then.
                unsafe {
                    let flags = libc::fcntl(fd, libc::F_GETFD);
                    if flags >= 0 {
                        libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
                    }
                }
            }
        }
        Some(hand)
    }

    /// A session made again from its pty master and its shell, this process's child still.
    pub fn make_session(moved: &MovedSession) -> Option<crate::pty::PtySession> {
        let handles = moved.handles.as_ref()?;
        let (fd, pid) = (handles.fd?, handles.pid?);
        // The shell must still be this process's child (an exec keeps it so).
        // SAFETY: signal 0 only checks that `pid` exists; nothing is sent.
        let alive = unsafe { libc::kill(pid as libc::pid_t, 0) } == 0;
        if !alive {
            return None;
        }
        // The fd comes from a file on disk: adopt it only if it is open and a terminal, never one of
        // the standard three, so a stale or edited hand-over cannot make this run own (and later close)
        // a descriptor something else holds.
        // SAFETY: fcntl and isatty only query the descriptor; an invalid one returns an error.
        let usable = fd > 2
            && unsafe { libc::fcntl(fd, libc::F_GETFD) } >= 0
            && unsafe { libc::isatty(fd) } == 1;
        if !usable {
            crate::applog::warn(&format!(
                "restart: fd {fd} in the hand-over is not an open pty: dropped"
            ));
            return None;
        }
        let master = FdMaster(
            // SAFETY: `fd` is open and a terminal (checked above), and is the pty master the run before
            // this one cleared close-on-exec on for this session alone; nothing else in this process
            // owns it, so the OwnedFd is its only owner.
            unsafe { OwnedFd::from_raw_fd(fd) },
            std::sync::Mutex::new(PtySize {
                rows: moved.rows,
                cols: moved.cols,
                pixel_width: 0,
                pixel_height: 0,
            }),
        );
        let reader = master.try_clone_reader().ok()?;
        let writer = master.take_writer().ok()?;
        let child = PidChild(pid);
        Some(crate::pty::PtySession {
            writer,
            pending_reader: Some(reader),
            master: Box::new(master),
            killer: crate::pty::Killer::new(child.clone_killer(), Some(pid)),
            child: Some(Box::new(child)),
            owner: Owner::default(),
            resized: 0,
            host: None,
            exit_notice: None,
            history_token: None,
            host_pane: None,
        })
    }

    /// A pty master by its file descriptor.
    pub struct FdMaster(OwnedFd, std::sync::Mutex<PtySize>);

    impl MasterPty for FdMaster {
        fn resize(&self, size: PtySize) -> anyhow::Result<()> {
            let ws = libc::winsize {
                ws_row: size.rows,
                ws_col: size.cols,
                ws_xpixel: size.pixel_width,
                ws_ypixel: size.pixel_height,
            };
            // SAFETY: TIOCSWINSZ reads one winsize, and `ws` is a live one; the fd is this master's own.
            if unsafe { libc::ioctl(self.0.as_raw_fd(), libc::TIOCSWINSZ as _, &ws) } != 0 {
                anyhow::bail!(
                    "resizing the pty failed: {}",
                    std::io::Error::last_os_error()
                );
            }
            *self.1.lock().unwrap_or_else(crate::applog::recovered) = size;
            Ok(())
        }

        fn get_size(&self) -> anyhow::Result<PtySize> {
            Ok(*self.1.lock().unwrap_or_else(crate::applog::recovered))
        }

        fn try_clone_reader(&self) -> anyhow::Result<Box<dyn Read + Send>> {
            Ok(Box::new(std::fs::File::from(self.0.try_clone()?)))
        }

        fn take_writer(&self) -> anyhow::Result<Box<dyn Write + Send>> {
            Ok(Box::new(std::fs::File::from(self.0.try_clone()?)))
        }

        fn process_group_leader(&self) -> Option<libc::pid_t> {
            // SAFETY: a query on this master's own open fd.
            let pgid = unsafe { libc::tcgetpgrp(self.0.as_raw_fd()) };
            (pgid > 0).then_some(pgid)
        }

        fn as_raw_fd(&self) -> Option<RawFd> {
            Some(self.0.as_raw_fd())
        }

        fn tty_name(&self) -> Option<PathBuf> {
            None
        }
    }

    /// A shell by its pid: this process's child.
    #[derive(Debug, Clone, Copy)]
    pub struct PidChild(u32);

    fn status_of(raw: libc::c_int) -> ExitStatus {
        if libc::WIFEXITED(raw) {
            ExitStatus::with_exit_code(libc::WEXITSTATUS(raw) as u32)
        } else {
            ExitStatus::with_signal(&format!("signal {}", libc::WTERMSIG(raw)))
        }
    }

    impl ChildKiller for PidChild {
        fn kill(&mut self) -> std::io::Result<()> {
            // SAFETY: sends a signal to a pid; no memory is involved.
            if unsafe { libc::kill(self.0 as libc::pid_t, libc::SIGHUP) } != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        }

        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(*self)
        }
    }

    impl Child for PidChild {
        fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
            let mut raw = 0;
            // SAFETY: `raw` is a live c_int for the status.
            match unsafe { libc::waitpid(self.0 as libc::pid_t, &mut raw, libc::WNOHANG) } {
                0 => Ok(None),
                -1 => Err(std::io::Error::last_os_error()),
                _ => Ok(Some(status_of(raw))),
            }
        }

        fn wait(&mut self) -> std::io::Result<ExitStatus> {
            let mut raw = 0;
            loop {
                // SAFETY: `raw` is a live c_int for the status.
                let r = unsafe { libc::waitpid(self.0 as libc::pid_t, &mut raw, 0) };
                if r >= 0 {
                    return Ok(status_of(raw));
                }
                let e = std::io::Error::last_os_error();
                if e.kind() != std::io::ErrorKind::Interrupted {
                    return Err(e);
                }
            }
        }

        fn process_id(&self) -> Option<u32> {
            Some(self.0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hand_over_round_trips() {
        let hand = HandOver {
            windows: vec![ParkedWindow {
                window_id: "w1".into(),
                payload: "{}".into(),
                sessions: vec!["s1".into()],
            }],
            sessions: vec![MovedSession {
                id: "s1".into(),
                held: b64().encode(b"held"),
                cols: 80,
                rows: 24,
                handles: Some(Handles {
                    fd: Some(7),
                    pid: Some(42),
                    ..Handles::default()
                }),
                ..MovedSession::default()
            }],
            relaunch: None,
            jobs: Vec::new(),
        };
        let back: HandOver = serde_json::from_str(&serde_json::to_string(&hand).unwrap()).unwrap();
        assert_eq!(back.sessions[0].handles, hand.sessions[0].handles);
        assert_eq!(back.windows[0].sessions, vec!["s1".to_string()]);
    }

    #[test]
    fn held_output_and_exit_are_handed_on_in_order() {
        use crate::session::Out;
        let (held, exited, code) = held_parts(vec![
            Out::Data(b"ab".to_vec()),
            Out::Checkpoint,
            Out::Data(b"c".to_vec()),
            Out::Exit(Some(3)),
        ]);
        assert_eq!(b64().decode(held).unwrap(), b"abc");
        assert!(exited);
        assert_eq!(code, Some(3));
    }

    /// A hand-over in one process, as one run to the next: a running shell is released, cut and taken
    /// out, made again from its handles, and parked again; the line it prints after the cut reaches the
    /// session made again, once, and nothing it printed before the cut comes twice.
    #[test]
    fn a_handed_over_shell_runs_on_and_its_output_comes_once() {
        use crate::session::{Emit, Out};
        use std::sync::{Arc, Mutex};
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let cmd = crate::pty::test_commands::either(
            "ping -n 3 127.0.0.1 >nul & echo late-marker & ping -n 30 127.0.0.1 >nul",
            "sleep 2; echo late-marker; sleep 30",
        );
        let old = SessionManager::new();
        let (mut session, reader) = crate::pty::spawn(cmd, 24, 80).expect("spawn");
        session.pending_reader = Some(reader);
        session.owner = Owner::new("w1");
        old.insert("a".into(), session);
        type Got = Arc<Mutex<Vec<u8>>>;
        let collect = |got: &Got| -> Emit {
            let got = got.clone();
            Arc::new(move |o: Out| {
                if let Out::Data(d) = o {
                    got.lock().unwrap().extend_from_slice(&d);
                }
            })
        };
        let (before, after): (Got, Got) = Default::default();
        old.start("a", |d| vec![Out::Data(d.to_vec())], collect(&before), 1)
            .unwrap();
        // ConPTY's first question answered, as the window does (conpty_hello.rs).
        let answer = |m: &SessionManager, got: &Got, answered: &mut bool| {
            if !*answered && String::from_utf8_lossy(&got.lock().unwrap()).contains("[6n") {
                let _ = m.write("a", b"[1;1R");
                *answered = true;
            }
        };
        let mut answered = false;
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_millis(600) {
            answer(&old, &before, &mut answered);
            std::thread::sleep(Duration::from_millis(20));
        }
        old.release("a", None, Duration::from_secs(60)).unwrap();
        let moved = old
            .take_moving("a", Duration::from_secs(5))
            .expect("taken out");
        assert!(moved.handles.is_some(), "its handles go with it");
        assert!(old.owner("a").is_none(), "the old run has it no more");

        let (new, offers) = (SessionManager::new(), TearOffs::default());
        let hand = HandOver {
            windows: vec![ParkedWindow {
                window_id: "w1".into(),
                payload: "P".into(),
                sessions: vec!["a".into()],
            }],
            sessions: vec![moved],
            relaunch: None,
            jobs: Vec::new(),
        };
        #[cfg(windows)]
        let made = rebuild(hand, &new, &offers, crate::holder::make_session);
        #[cfg(unix)]
        let made = rebuild(hand, &new, &offers, exec::make_session);
        assert_eq!(made, 1);
        tear_off::claim_tab(&offers, &new, &tear_off::parked_token("w1"), "w2")
            .expect("parked again");
        new.start("a", |d| vec![Out::Data(d.to_vec())], collect(&after), 1)
            .unwrap();
        new.flush("a", "w2", collect(&after), 2).unwrap();
        let both = || {
            let mut all = before.lock().unwrap().clone();
            all.extend_from_slice(&after.lock().unwrap());
            String::from_utf8_lossy(&all).to_string()
        };
        let start = std::time::Instant::now();
        while !both().contains("late-marker") && start.elapsed() < Duration::from_secs(20) {
            answer(&new, &after, &mut answered);
            std::thread::sleep(Duration::from_millis(50));
        }
        let text = both();
        assert_eq!(
            text.matches("late-marker").count(),
            1,
            "the line after the cut, once: {text:?}"
        );
        assert!(
            String::from_utf8_lossy(&after.lock().unwrap()).contains("late-marker"),
            "printed after the cut, it reached the session made again"
        );
        new.kill_all();
    }

    /// The next run's side: a session whose shell ended on the way comes back as an exit its page is
    /// told; the window is parked again under its id with its sessions.
    #[test]
    fn a_rebuilt_window_is_parked_again_with_its_sessions() {
        let (sessions, offers) = (SessionManager::new(), TearOffs::default());
        let hand = HandOver {
            windows: vec![ParkedWindow {
                window_id: "w1".into(),
                payload: "P".into(),
                sessions: vec!["gone".into()],
            }],
            sessions: vec![MovedSession {
                id: "gone".into(),
                held: b64().encode(b"last words"),
                exited: true,
                code: Some(0),
                cols: 80,
                rows: 24,
                ..MovedSession::default()
            }],
            relaunch: None,
            jobs: Vec::new(),
        };
        assert_eq!(rebuild(hand, &sessions, &offers, |_| None), 0);
        let claimed =
            tear_off::claim_tab(&offers, &sessions, &tear_off::parked_token("w1"), "main");
        assert_eq!(claimed, Some(("P".to_string(), vec!["gone".to_string()])));
        let owner = sessions
            .owner("gone")
            .expect("its exit is kept for its page");
        let got = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let to = got.clone();
        owner.attach(std::sync::Arc::new(move |o| to.lock().unwrap().push(o)), 1);
        owner.flush();
        assert_eq!(
            *got.lock().unwrap(),
            vec![
                crate::session::Out::Data(b"last words".to_vec()),
                crate::session::Out::Exit(Some(0))
            ]
        );
    }
}
