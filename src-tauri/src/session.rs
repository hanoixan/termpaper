use crate::pty::{self, PtySession};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// The window a session belongs to: its output goes there, and closing or
/// reloading that window ends it, unless it is moving (torn off, not yet
/// adopted by another window). Shared with the session's output callbacks,
/// so output follows an adoption.
#[derive(Clone, Default)]
pub struct Owner(Arc<Mutex<OwnerState>>);

#[derive(Default)]
struct OwnerState {
    label: Option<String>,
    moving: bool,
    /// The window opened to adopt it, once known.
    target: Option<String>,
    /// Counts releases, so a wait for a claim ends only the release it began with.
    releases: u64,
}

impl Owner {
    pub fn new(label: &str) -> Self {
        Self(Arc::new(Mutex::new(OwnerState { label: Some(label.to_string()), ..Default::default() })))
    }

    /// The owning window's label; None for a session made outside a window.
    pub fn label(&self) -> Option<String> {
        self.0.lock().unwrap().label.clone()
    }

    fn ended_with(&self, label: &str) -> bool {
        let state = self.0.lock().unwrap();
        !state.moving && state.label.as_deref() == Some(label)
    }

    fn moving_to(&self, label: &str) -> bool {
        let state = self.0.lock().unwrap();
        state.moving && state.target.as_deref() == Some(label)
    }
}

/// How long a torn-off session waits for a window to adopt it before it ends:
/// 10 s while it has no target (an existing window adopts at once, or none
/// will); 2 min once a window was opened for it, which may load slowly (that
/// window closing or reloading first ends it anyway).
pub fn claim_within(target: Option<&str>) -> std::time::Duration {
    std::time::Duration::from_secs(if target.is_some() { 120 } else { 10 })
}

/// Windows whose page has loaded: a second load of one is a reload.
#[derive(Default)]
pub struct ReadyWindows(Mutex<std::collections::HashSet<String>>);

impl ReadyWindows {
    /// Window `label`'s page has loaded; true if it had loaded before (a reload).
    pub fn reloaded(&self, label: &str) -> bool {
        !self.0.lock().unwrap().insert(label.to_string())
    }

    /// Window `label` is gone.
    pub fn forget(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
}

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
        close_in(&self.sessions, id);
    }

    /// Marks a session as on its way to another window (torn off): closing
    /// or reloading its window leaves it running until a window adopts it.
    /// `target` is the window opened for it, when known: that window closing
    /// or reloading before it adopts the session ends it. So does no window
    /// adopting it within `claim_within` (counted from the latest release).
    pub fn release(&self, id: &str, target: Option<&str>, claim_within: std::time::Duration) -> Result<(), String> {
        let (owner, release) = self.with_session(id, |s| {
            let mut state = s.owner.0.lock().unwrap();
            state.moving = true;
            state.target = target.map(str::to_string);
            state.releases += 1;
            (s.owner.clone(), state.releases)
        })?;
        let sessions = self.sessions.clone();
        let id = id.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(claim_within);
            let unclaimed = {
                let state = owner.0.lock().unwrap();
                state.moving && state.releases == release
            };
            if unclaimed {
                crate::applog::log(&format!("session {id}: torn off and not adopted within {claim_within:?}; ended"));
                close_in(&sessions, &id);
            }
        });
        Ok(())
    }

    /// Ends the sessions on their way to window `label`, which closed or
    /// reloaded before adopting them. Their ids.
    pub fn close_moving_to(&self, label: &str) -> Vec<String> {
        self.close_where(|owner| owner.moving_to(label))
    }

    /// Makes `label` the session's window, where its output now goes.
    pub fn adopt(&self, id: &str, label: &str) -> Result<(), String> {
        self.with_session(id, |s| {
            let mut state = s.owner.0.lock().unwrap();
            state.label = Some(label.to_string());
            state.moving = false;
            state.target = None;
        })
    }

    /// Ends the sessions of window `label` (closed, or its page reloaded),
    /// except ones on their way to another window. Their ids.
    pub fn close_owned_by(&self, label: &str) -> Vec<String> {
        self.close_where(|owner| owner.ended_with(label))
    }

    fn close_where(&self, ends: impl Fn(&Owner) -> bool) -> Vec<String> {
        let ids: Vec<String> = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, s)| ends(&s.owner))
            .map(|(id, _)| id.clone())
            .collect();
        for id in &ids {
            self.close(id);
        }
        ids
    }

    /// The ids of the live sessions.
    pub fn ids(&self) -> Vec<String> {
        self.sessions.lock().unwrap().keys().cloned().collect()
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

/// `SessionManager::close` on the map itself.
fn close_in(sessions: &Mutex<HashMap<String, PtySession>>, id: &str) {
    if let Some(session) = take(sessions, id) {
        let killer = session.killer.clone();
        std::thread::spawn(move || killer.kill());
    }
}

/// Tests that spawn shells run one at a time, so the console host a test
/// spawned is the one it finds.
#[cfg(test)]
pub(crate) static SPAWN_SERIAL: Mutex<()> = Mutex::new(());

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

    use super::SPAWN_SERIAL as SERIAL;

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

/// A session belongs to the window showing it: closing or reloading that
/// window ends it, unless it is on its way to another window (torn off).
#[cfg(test)]
mod owner_tests {
    use super::*;
    use portable_pty::CommandBuilder;
    use std::time::{Duration, Instant};

    /// Longer than any test: no unclaimed session ends meanwhile.
    const LONG: Duration = Duration::from_secs(60);

    fn long_running() -> CommandBuilder {
        #[cfg(windows)]
        {
            let mut cmd = CommandBuilder::new("cmd.exe");
            cmd.args(["/c", "ping -n 30 127.0.0.1 >nul"]);
            cmd
        }
        #[cfg(not(windows))]
        {
            let mut cmd = CommandBuilder::new("sh");
            cmd.args(["-c", "sleep 30"]);
            cmd
        }
    }

    fn serial() -> std::sync::MutexGuard<'static, ()> {
        SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn add(manager: &SessionManager, id: &str, window: &str) {
        let (mut session, reader) = pty::spawn(long_running(), 24, 80).expect("spawn");
        session.pending_reader = Some(reader);
        session.owner = Owner::new(window);
        manager.insert(id.to_string(), session);
    }

    fn has(manager: &SessionManager, id: &str) -> bool {
        manager.with_session(id, |_| ()).is_ok()
    }

    fn sorted(mut ids: Vec<String>) -> Vec<String> {
        ids.sort();
        ids
    }

    #[test]
    fn a_closed_window_ends_its_sessions_but_not_one_on_its_way_elsewhere() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        add(&m, "b", "w2");
        add(&m, "c", "w1");
        m.release("c", None, LONG).unwrap();

        assert_eq!(sorted(m.close_owned_by("w1")), vec!["a"]);
        assert!(!has(&m, "a"));
        assert!(has(&m, "b"));
        assert!(has(&m, "c"), "a torn-off session went with its old window");

        m.adopt("c", "w2").unwrap();
        assert!(m.close_owned_by("w1").is_empty());
        assert_eq!(sorted(m.close_owned_by("w2")), vec!["b", "c"]);
        assert!(m.ids().is_empty());
        m.kill_all();
    }

    #[test]
    fn adopting_or_releasing_a_session_that_is_gone_fails() {
        let m = SessionManager::new();
        assert!(m.adopt("gone", "w1").is_err());
        assert!(m.release("gone", None, LONG).is_err());
    }

    #[test]
    fn output_follows_the_session_to_the_window_that_adopts_it() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        // The output callback holds the owner from when output started.
        let owner = m.with_session("a", |s| s.owner.clone()).unwrap();
        assert_eq!(owner.label().as_deref(), Some("w1"));
        m.release("a", None, LONG).unwrap();
        m.adopt("a", "w2").unwrap();
        assert_eq!(owner.label().as_deref(), Some("w2"));
        assert!(pty::event_target(&owner) == tauri::EventTarget::webview_window("w2"));
        // A session made outside any window (none in the app) is heard by all.
        assert!(pty::event_target(&Owner::default()) == tauri::EventTarget::Any);
        m.kill_all();
    }

    #[test]
    fn ids_lists_the_live_sessions() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        add(&m, "b", "w1");
        assert_eq!(sorted(m.ids()), vec!["a", "b"]);
        m.close("a");
        assert_eq!(m.ids(), vec!["b"]);
        m.kill_all();
    }

    fn until_gone(m: &SessionManager, id: &str, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if !has(m, id) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    #[test]
    fn a_torn_off_session_no_window_claims_ends() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        m.release("a", None, Duration::from_millis(100)).unwrap();
        assert!(until_gone(&m, "a", Duration::from_secs(2)), "an unclaimed session still runs");
        m.kill_all();
    }

    #[test]
    fn a_torn_off_session_claimed_in_time_stays() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        m.release("a", None, Duration::from_millis(100)).unwrap();
        m.adopt("a", "w2").unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(has(&m, "a"));
        m.kill_all();
    }

    #[test]
    fn releasing_again_restarts_the_wait() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        m.release("a", None, Duration::from_millis(100)).unwrap();
        // The tab was not dropped on a window: a new one opens for it.
        m.release("a", Some("w2"), LONG).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(has(&m, "a"));
        m.kill_all();
    }

    #[test]
    fn a_torn_off_session_ends_with_the_window_it_was_going_to() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        add(&m, "b", "w1");
        add(&m, "c", "w2");
        m.release("a", Some("w2"), LONG).unwrap();
        m.release("b", Some("w3"), LONG).unwrap();
        // The new window closed, crashed or reloaded before adopting it.
        assert_eq!(m.close_moving_to("w2"), vec!["a"]);
        assert!(has(&m, "b"));
        assert!(has(&m, "c"), "w2's own sessions are close_owned_by's");
        m.adopt("b", "w3").unwrap();
        assert!(m.close_moving_to("w3").is_empty(), "adopted: no longer moving");
        m.kill_all();
    }

    #[test]
    fn a_session_waits_longer_for_a_window_opened_for_it() {
        // Dropped on no window yet: a window takes it at once, or none will.
        assert_eq!(claim_within(None), Duration::from_secs(10));
        // A new window may load slowly; its closing or reloading ends the session anyway.
        assert_eq!(claim_within(Some("w2")), Duration::from_secs(120));
    }

    #[test]
    fn a_window_reloads_from_its_second_ready_on() {
        let ready = ReadyWindows::default();
        assert!(!ready.reloaded("w1"));
        assert!(ready.reloaded("w1"));
        assert!(!ready.reloaded("w2"));
        ready.forget("w1");
        assert!(!ready.reloaded("w1"));
    }
}
