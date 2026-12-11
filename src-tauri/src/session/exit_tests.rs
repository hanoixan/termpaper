use super::*;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use super::SPAWN_SERIAL as SERIAL;
use crate::pty::test_commands::script;

/// What reached a window, and which.
type Sent = Arc<Mutex<Vec<(Option<String>, Out)>>>;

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
    sent: Sent,
    /// The child's input, written straight (not through the manager).
    input: Arc<Mutex<Box<dyn Write + Send>>>,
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
    let input = Arc::new(Mutex::new(std::mem::replace(
        &mut session.writer,
        Box::new(std::io::sink()),
    )));
    let writer = input.clone();
    manager.insert("s".to_string(), session);
    let out = Arc::new(Mutex::new(Vec::new()));
    let out_data = out.clone();
    let (tx, exits) = mpsc::channel();
    let tx = Mutex::new(tx);
    let sent = Arc::new(Mutex::new(Vec::new()));
    let sent_to = sent.clone();
    let emit: Emit = Arc::new(move |out: Out| {
        if let Out::Exit(code) = out {
            let _ = tx.lock().unwrap().send(code);
        }
        sent_to.lock().unwrap().push((None, out));
    });
    let started = manager
        .start(
            "s",
            move |data| {
                let asks = |q: &[u8]| data.windows(q.len()).any(|w| w == q);
                let mut writer = writer.lock().unwrap();
                if asks(b"\x1b[6n") {
                    let _ = writer.write_all(b"\x1b[1;1R");
                }
                if asks(b"\x1b[c") {
                    let _ = writer.write_all(b"\x1b[?1;2c");
                }
                let _ = writer.flush();
                out_data.lock().unwrap().extend_from_slice(data);
                vec![Out::Data(data.to_vec())]
            },
            emit,
            1,
        )
        .expect("start");
    assert!(started);
    Started {
        manager,
        out,
        exits,
        reader_ended,
        host,
        sent,
        input,
    }
}

/// The channel of window `label`: what it gets goes to `sent`, marked with it.
fn to(sent: &Sent, label: &str) -> Emit {
    let (sent, label) = (sent.clone(), label.to_string());
    Arc::new(move |out: Out| sent.lock().unwrap().push((Some(label.clone()), out)))
}

fn until(what: &str, limit: Duration, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !done() {
        assert!(Instant::now() < deadline, "{what} not within {limit:?}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// A session closed before its output started lets go of its terminal once its child is
/// reaped, though a background job of its own (another process group, ignoring the hangup)
/// still holds the terminal: that job gets the hangup, as it did before output was drained.
#[cfg(unix)]
#[test]
fn a_session_closed_before_its_output_started_lets_go_of_its_terminal() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let pid_file = std::env::temp_dir().join(format!("termpaper-bg-{}", std::process::id()));
    let _ = std::fs::remove_file(&pid_file);
    let manager = SessionManager::new();
    let (mut session, reader) = pty::spawn(
        script(&format!(
            "set -m; (trap '' HUP; exec sleep 30) & echo $! > '{}'; sleep 30",
            pid_file.display()
        )),
        24,
        80,
    )
    .expect("spawn");
    let reader_dropped = Arc::new(AtomicBool::new(false));
    session.pending_reader = Some(Box::new(DropFlag(reader, reader_dropped.clone())));
    manager.insert("s".to_string(), session);
    until("the background job", Duration::from_secs(5), || {
        std::fs::read_to_string(&pid_file).is_ok_and(|p| !p.trim().is_empty())
    });
    let job: libc::pid_t = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    manager.close("s");
    let dropped = (|| {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if reader_dropped.load(Ordering::SeqCst) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    })();
    unsafe { libc::kill(job, libc::SIGKILL) };
    let _ = std::fs::remove_file(&pid_file);
    assert!(
        dropped,
        "the unstarted output's reader still held 3 s after the close"
    );
}

/// A session closed while its reading waits for the window (which acknowledges nothing more)
/// still ends: on macOS its child cannot finish exiting until the output is read.
#[test]
fn a_session_closed_while_its_reading_waits_for_the_window_ends() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let s = start(if cfg!(windows) {
        "for /L %i in () do @echo yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"
    } else {
        "yes"
    });
    until("reading to pause", Duration::from_secs(20), || {
        s.manager.owner_of("s").is_some_and(|o| o.flow().behind())
    });
    s.manager.close("s");
    s.exits
        .recv_timeout(Duration::from_secs(10))
        .expect("no exit within 10 s of the close");
}

#[test]
fn output_and_exit_arrive_within_a_second() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let s = start("echo hello");
    let code = s
        .exits
        .recv_timeout(Duration::from_secs(1))
        .expect("no exit within 1 s");
    assert_eq!(code, Some(0));
    let text = String::from_utf8_lossy(&s.out.lock().unwrap()).to_string();
    assert!(text.contains("hello"), "output before the exit: {text:?}");
    // The session is gone with the child, and its reader with it.
    assert!(s.manager.with_session("s", |_| ()).is_err());
    until("reader end", Duration::from_secs(1), || {
        s.reader_ended.load(Ordering::SeqCst)
    });
    // The console host goes too (there is none on POSIX).
    #[cfg(windows)]
    assert!(s.host.is_some(), "found no console host for the spawn");
    if let Some(host) = &s.host {
        until("console host exit", Duration::from_secs(2), || {
            !crate::conpty_host::child_hosts()
                .iter()
                .any(|h| h.pid == host.pid)
        });
    }
}

/// A reply written to a reader in line mode comes back in the output (ConPTY renders cmd's
/// echo of it as ^A1533;…^G, with cursor moves inside): the echo of exactly what was written
/// is stripped, and the rest of the output stays.
fn echo_round_trip(frame: &[u8]) {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    let s = start("set /p X=& echo got-it");
    #[cfg(not(windows))]
    let s = start("read X; echo got-it");
    let log = crate::echo_strip::EchoLog::shared();
    std::thread::sleep(Duration::from_millis(300));
    log.lock().unwrap().record_at(frame, Instant::now());
    let mut input = s.input.lock().unwrap();
    input.write_all(frame).unwrap();
    input.write_all(b"\r").unwrap();
    input.flush().unwrap();
    drop(input);
    let exited = s.exits.recv_timeout(Duration::from_secs(5));
    let raw = s.out.lock().unwrap().clone();
    assert!(
        exited.is_ok(),
        "no exit within 5 s: {:?}",
        String::from_utf8_lossy(&raw)
    );
    let shown = crate::echo_strip::EchoStripper::with_log(log).process(&raw);
    let raw_text = String::from_utf8_lossy(&raw).to_string();
    let shown_text = String::from_utf8_lossy(&shown).to_string();
    assert!(shown_text.contains("got-it"), "{shown_text:?}");
    assert!(
        !shown_text.contains("1533;"),
        "echo left in the output: {shown_text:?} (raw {raw_text:?})"
    );
}

#[test]
fn the_echo_of_a_reply_written_to_a_line_mode_reader_is_stripped() {
    echo_round_trip(b"\x011533;mr;h=Ab1;r=24\x07");
}

#[test]
fn the_echo_of_a_reply_longer_than_a_line_is_stripped() {
    let mut frame = b"\x011533;x;k=Ab1;i=0:".to_vec();
    frame.extend(std::iter::repeat_n(b'Q', 200));
    frame.push(0x07);
    echo_round_trip(&frame);
}

#[test]
fn exit_code_is_reported() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let s = start("exit 3");
    assert_eq!(
        s.exits
            .recv_timeout(Duration::from_secs(1))
            .expect("no exit within 1 s"),
        Some(3)
    );
}

/// A tab torn off: its output, and its child's exit, wait for the window
/// that takes it, and reach it in order, the exit last.
#[test]
fn an_exit_while_moving_reaches_the_window_that_takes_it_after_the_output() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    let s = start("ping -n 2 127.0.0.1 >nul & echo moved & exit 3");
    #[cfg(not(windows))]
    let s = start("sleep 1; echo moved; exit 3");
    s.manager
        .release("s", None, Duration::from_secs(60))
        .unwrap();
    until("child exit", Duration::from_secs(5), || {
        s.manager.with_session("s", |_| ()).is_err()
    });
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        !s.sent
            .lock()
            .unwrap()
            .iter()
            .any(|(_, o)| matches!(o, Out::Exit(_))),
        "the exit reached a window while the tab moved"
    );
    let before = s.sent.lock().unwrap().len();

    s.manager.adopt("s", "w2").unwrap();
    // Only the window that adopted it takes it.
    assert_eq!(s.manager.flush("s", "w3", to(&s.sent, "w3"), 2), Ok(false));
    assert_eq!(
        s.sent.lock().unwrap().len(),
        before,
        "flushed to another window"
    );
    assert_eq!(s.manager.flush("s", "w2", to(&s.sent, "w2"), 2), Ok(true));
    {
        let sent = s.sent.lock().unwrap();
        let flushed = &sent[before..];
        let text: Vec<u8> = flushed
            .iter()
            .filter_map(|(_, o)| {
                if let Out::Data(d) = o {
                    Some(d.clone())
                } else {
                    None
                }
            })
            .flatten()
            .collect();
        let text = String::from_utf8_lossy(&text).to_string();
        assert!(text.contains("moved"), "output while moving: {text:?}");
        assert_eq!(
            flushed.last().map(|(_, o)| o.clone()),
            Some(Out::Exit(Some(3)))
        );
        assert!(flushed.iter().all(|(l, _)| l.as_deref() == Some("w2")));
    }
    // Taken: gone for good, and flushed once.
    assert!(
        s.manager.flush("s", "w2", to(&s.sent, "w2"), 2).is_err(),
        "flushed twice"
    );
}

/// A pane closed (or a tab that failed to open) whose session's exit was
/// held: nothing of it is kept.
#[test]
fn closing_a_session_whose_exit_is_held_forgets_it() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    let s = start("ping -n 2 127.0.0.1 >nul & exit 3");
    #[cfg(not(windows))]
    let s = start("sleep 1; exit 3");
    s.manager
        .release("s", None, Duration::from_secs(60))
        .unwrap();
    until("child exit", Duration::from_secs(5), || {
        s.manager.with_session("s", |_| ()).is_err()
    });
    std::thread::sleep(Duration::from_millis(300));
    s.manager.adopt("s", "w2").unwrap();
    s.manager.close("s");
    assert!(
        s.manager.flush("s", "w2", to(&s.sent, "w2"), 2).is_err(),
        "a closed session flushed"
    );
}

#[test]
fn close_after_exit_is_harmless() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let s = start("exit 0");
    assert_eq!(
        s.exits
            .recv_timeout(Duration::from_secs(1))
            .expect("no exit within 1 s"),
        Some(0)
    );
    s.manager.close("s");
    s.manager.close("s");
    assert!(
        s.exits.recv_timeout(Duration::from_millis(200)).is_err(),
        "a second exit"
    );
}

#[test]
fn close_ends_a_running_child_and_exit_follows_once() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    let s = start("ping -n 30 127.0.0.1 >nul");
    #[cfg(not(windows))]
    let s = start("sleep 30");
    assert!(
        s.exits.recv_timeout(Duration::from_millis(300)).is_err(),
        "exited early"
    );
    s.manager.close("s");
    s.exits
        .recv_timeout(Duration::from_secs(1))
        .expect("no exit within 1 s of close");
    s.manager.close("s");
    assert!(
        s.exits.recv_timeout(Duration::from_millis(200)).is_err(),
        "a second exit"
    );
    until("reader end", Duration::from_secs(1), || {
        s.reader_ended.load(Ordering::SeqCst)
    });
}

/// The child is ended before its pseudo console closes, every time: its
/// exit is the kill's (TerminateProcess, code 1), not the console's going.
#[cfg(windows)]
#[test]
fn close_ends_the_child_before_its_console() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    for _ in 0..3 {
        let s = start("ping -n 30 127.0.0.1 >nul");
        std::thread::sleep(Duration::from_millis(200));
        s.manager.close("s");
        assert_eq!(
            s.exits
                .recv_timeout(Duration::from_secs(2))
                .expect("no exit"),
            Some(1)
        );
    }
}

/// Hangup is ignored, so close falls back to SIGKILL after the grace.
#[cfg(unix)]
#[test]
fn close_ends_a_child_that_ignores_hangup() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let s = start("trap '' HUP; sleep 30");
    assert!(
        s.exits.recv_timeout(Duration::from_millis(300)).is_err(),
        "exited early"
    );
    s.manager.close("s");
    s.exits
        .recv_timeout(Duration::from_secs(1))
        .expect("no exit within 1 s of close");
}

#[cfg(unix)]
#[test]
fn kill_all_ends_a_child_that_ignores_hangup() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let s = start("trap '' HUP; sleep 30");
    assert!(
        s.exits.recv_timeout(Duration::from_millis(300)).is_err(),
        "exited early"
    );
    s.manager.kill_all();
    s.exits
        .recv_timeout(Duration::from_secs(1))
        .expect("no exit within 1 s of kill_all");
}

/// Once the waiter has reaped the child its pid may be reused: no signal.
#[cfg(unix)]
#[test]
fn a_reaped_child_is_not_signaled() {
    use portable_pty::ChildKiller;
    let mut other = std::process::Command::new("sleep")
        .arg("30")
        .spawn()
        .expect("sleep");
    let killer = pty::Killer::new(other.clone_killer(), Some(other.id()));
    killer.mark_reaped();
    killer.kill();
    std::thread::sleep(Duration::from_millis(400));
    let alive = other.try_wait().unwrap().is_none();
    let _ = other.kill();
    let _ = other.wait();
    assert!(alive, "a reaped pid was signaled");
}
