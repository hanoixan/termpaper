use crate::pty::{self, PtySession};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

pub struct SessionManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn insert(&self, id: String, session: PtySession) {
        self.sessions.lock().unwrap().insert(id, session);
    }

    pub fn with_session<F, R>(&self, id: &str, f: F) -> Result<R, String>
    where
        F: FnOnce(&mut PtySession) -> R,
    {
        let mut sessions = self.sessions.lock().unwrap();
        match sessions.get_mut(id) {
            Some(session) => Ok(f(session)),
            None => Err(format!("Session not found: {}", id)),
        }
    }

    /// Starts a session's output: `on_data` gets each chunk, and `on_exit` the
    /// child's exit code (None if it could not be read), once, after the last
    /// output. When the child exits the session is removed, which closes its
    /// pseudo console. False if already started.
    pub fn start(
        &self,
        id: &str,
        on_data: impl FnMut(&[u8]) + Send + 'static,
        on_exit: impl FnOnce(Option<u32>) + Send + 'static,
    ) -> Result<bool, String> {
        let (reader, child, killer) = self.with_session(id, |s| {
            if s.pending_reader.is_some() && s.child.is_some() {
                (s.pending_reader.take(), s.child.take(), s.killer.clone())
            } else {
                (None, None, s.killer.clone())
            }
        })?;
        let (Some(reader), Some(child)) = (reader, child) else {
            return Ok(false);
        };
        let sessions = self.sessions.clone();
        let id = id.to_string();
        let teardown = move || drop(take(&sessions, &id));
        pty::watch(child, killer, reader, on_data, teardown, on_exit);
        Ok(true)
    }

    /// Ends a session: stops its child if still running, and closes its pseudo
    /// console. Nothing if already gone (closed, or its child exited).
    /// Returns at once; the kill's grace period (POSIX) runs on its own thread.
    pub fn close(&self, id: &str) {
        if let Some(session) = take(&self.sessions, id) {
            let killer = session.killer.clone();
            std::thread::spawn(move || killer.kill());
        }
    }

    /// Ends every session, waiting for the kills (and their grace periods,
    /// together rather than one after another).
    pub fn kill_all(&self) {
        let drained: Vec<PtySession> = self.sessions.lock().unwrap().drain().map(|(_, s)| s).collect();
        let kills: Vec<_> = drained
            .iter()
            .map(|s| {
                let killer = s.killer.clone();
                std::thread::spawn(move || killer.kill())
            })
            .collect();
        for kill in kills {
            let _ = kill.join();
        }
    }
}

/// Removes a session from the map; the caller drops it after the lock is
/// released, since closing a pseudo console can wait on its host.
fn take(sessions: &Mutex<HashMap<String, PtySession>>, id: &str) -> Option<PtySession> {
    sessions.lock().unwrap().remove(id)
}

/// A child's exit is seen, with its code, soon after it happens; the pseudo
/// console is closed then, so the reader ends and the console host goes.
#[cfg(test)]
mod exit_tests {
    use super::*;
    use portable_pty::CommandBuilder;
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    /// One at a time, so the console host a test spawned is the one it finds.
    static SERIAL: Mutex<()> = Mutex::new(());

    fn script(text: &str) -> CommandBuilder {
        let mut cmd;
        #[cfg(windows)]
        {
            cmd = CommandBuilder::new("cmd.exe");
            cmd.args(["/c", text]);
        }
        #[cfg(not(windows))]
        {
            cmd = CommandBuilder::new("sh");
            cmd.args(["-c", text]);
        }
        cmd
    }

    /// Sets its flag when dropped, which the read loop does when it ends.
    struct DropFlag(Box<dyn Read + Send>, Arc<AtomicBool>);
    impl Read for DropFlag {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.0.read(buf)
        }
    }
    impl Drop for DropFlag {
        fn drop(&mut self) {
            self.1.store(true, Ordering::SeqCst);
        }
    }

    struct Started {
        manager: SessionManager,
        out: Arc<Mutex<Vec<u8>>>,
        exits: mpsc::Receiver<Option<u32>>,
        reader_ended: Arc<AtomicBool>,
        host: Option<crate::conpty_host::HostProcess>,
    }

    fn start(text: &str) -> Started {
        let manager = SessionManager::new();
        let before = crate::conpty_host::child_hosts();
        let (mut session, reader) = pty::spawn(script(text), 24, 80).expect("spawn");
        let host = crate::conpty_host::new_host(&before, crate::conpty_host::child_hosts());
        let reader_ended = Arc::new(AtomicBool::new(false));
        session.pending_reader = Some(Box::new(DropFlag(reader, reader_ended.clone())));
        // ConPTY's host asks for the cursor position (DSR) and the device
        // attributes (DA1), and holds the child back for up to a second
        // until they are answered: answer them, as xterm does in the app.
        let mut writer = std::mem::replace(&mut session.writer, Box::new(std::io::sink()));
        manager.insert("s".to_string(), session);
        let out = Arc::new(Mutex::new(Vec::new()));
        let out_data = out.clone();
        let (tx, exits) = mpsc::channel();
        let started = manager
            .start(
                "s",
                move |data| {
                    let asks = |q: &[u8]| data.windows(q.len()).any(|w| w == q);
                    if asks(b"\x1b[6n") {
                        let _ = writer.write_all(b"\x1b[1;1R");
                    }
                    if asks(b"\x1b[c") {
                        let _ = writer.write_all(b"\x1b[?1;2c");
                    }
                    let _ = writer.flush();
                    out_data.lock().unwrap().extend_from_slice(data);
                },
                move |code| {
                    let _ = tx.send(code);
                },
            )
            .expect("start");
        assert!(started);
        Started { manager, out, exits, reader_ended, host }
    }

    fn until(what: &str, limit: Duration, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + limit;
        while !done() {
            assert!(Instant::now() < deadline, "{what} not within {limit:?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn output_and_exit_arrive_within_a_second() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("echo hello");
        let code = s.exits.recv_timeout(Duration::from_secs(1)).expect("no exit within 1 s");
        assert_eq!(code, Some(0));
        let text = String::from_utf8_lossy(&s.out.lock().unwrap()).to_string();
        assert!(text.contains("hello"), "output before the exit: {text:?}");
        // The session is gone with the child, and its reader with it.
        assert!(s.manager.with_session("s", |_| ()).is_err());
        until("reader end", Duration::from_secs(1), || s.reader_ended.load(Ordering::SeqCst));
        // The console host goes too (there is none on POSIX).
        #[cfg(windows)]
        assert!(s.host.is_some(), "found no console host for the spawn");
        if let Some(host) = &s.host {
            until("console host exit", Duration::from_secs(2), || {
                !crate::conpty_host::child_hosts().iter().any(|h| h.pid == host.pid)
            });
        }
    }

    #[test]
    fn exit_code_is_reported() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("exit 3");
        assert_eq!(s.exits.recv_timeout(Duration::from_secs(1)).expect("no exit within 1 s"), Some(3));
    }

    #[test]
    fn close_after_exit_is_harmless() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("exit 0");
        assert_eq!(s.exits.recv_timeout(Duration::from_secs(1)).expect("no exit within 1 s"), Some(0));
        s.manager.close("s");
        s.manager.close("s");
        assert!(s.exits.recv_timeout(Duration::from_millis(200)).is_err(), "a second exit");
    }

    #[test]
    fn close_ends_a_running_child_and_exit_follows_once() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(windows)]
        let s = start("ping -n 30 127.0.0.1 >nul");
        #[cfg(not(windows))]
        let s = start("sleep 30");
        assert!(s.exits.recv_timeout(Duration::from_millis(300)).is_err(), "exited early");
        s.manager.close("s");
        s.exits.recv_timeout(Duration::from_secs(1)).expect("no exit within 1 s of close");
        s.manager.close("s");
        assert!(s.exits.recv_timeout(Duration::from_millis(200)).is_err(), "a second exit");
        until("reader end", Duration::from_secs(1), || s.reader_ended.load(Ordering::SeqCst));
    }

    /// Hangup is ignored, so close falls back to SIGKILL after the grace.
    #[cfg(unix)]
    #[test]
    fn close_ends_a_child_that_ignores_hangup() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("trap '' HUP; sleep 30");
        assert!(s.exits.recv_timeout(Duration::from_millis(300)).is_err(), "exited early");
        s.manager.close("s");
        s.exits.recv_timeout(Duration::from_secs(1)).expect("no exit within 1 s of close");
    }

    #[cfg(unix)]
    #[test]
    fn kill_all_ends_a_child_that_ignores_hangup() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("trap '' HUP; sleep 30");
        assert!(s.exits.recv_timeout(Duration::from_millis(300)).is_err(), "exited early");
        s.manager.kill_all();
        s.exits.recv_timeout(Duration::from_secs(1)).expect("no exit within 1 s of kill_all");
    }

    /// Once the waiter has reaped the child its pid may be reused: no signal.
    #[cfg(unix)]
    #[test]
    fn a_reaped_child_is_not_signalled() {
        use portable_pty::ChildKiller;
        let mut other = std::process::Command::new("sleep").arg("30").spawn().expect("sleep");
        let killer = pty::Killer::new(other.clone_killer(), Some(other.id()));
        killer.mark_reaped();
        killer.kill();
        std::thread::sleep(Duration::from_millis(400));
        let alive = other.try_wait().unwrap().is_none();
        let _ = other.kill();
        let _ = other.wait();
        assert!(alive, "a reaped pid was signalled");
    }
}
