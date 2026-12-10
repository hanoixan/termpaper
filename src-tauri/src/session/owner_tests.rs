use super::*;
use crate::pty::test_commands::long_running;
use std::time::{Duration, Instant};

/// Longer than any test: no unclaimed session ends meanwhile.
const LONG: Duration = Duration::from_secs(60);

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

/// No waiter owns a child whose output never started: closing it reaps it
/// at once (no zombie, no full grace for one that went on SIGHUP).
#[cfg(unix)]
#[test]
fn a_never_started_child_is_reaped_when_closed() {
    let _serial = serial();
    let m = SessionManager::new();
    add(&m, "a", "w1");
    let pid = m
        .with_session("a", |s| s.child.as_ref().unwrap().process_id().unwrap())
        .unwrap() as libc::pid_t;
    m.close("a");
    let deadline = Instant::now() + Duration::from_millis(150);
    // A zombie still answers signal 0; a reaped pid does not.
    while unsafe { libc::kill(pid, 0) } == 0 {
        assert!(
            Instant::now() < deadline,
            "child {pid} not reaped within 150 ms of close"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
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
    m.kill_all();
}

/// A big paste to a child that never reads its input (audit: 8 MiB took
/// 9.9 s, and every other session's input and resizes waited for it).
#[test]
fn input_to_a_child_that_does_not_read_holds_up_nothing_else() {
    let _serial = serial();
    let m = SessionManager::new();
    add(&m, "stuck", "w1");
    add(&m, "b", "w1");
    let t = Instant::now();
    assert_eq!(
        m.write("stuck", &vec![b'x'; 8 << 20]).map(|p| p.accepted),
        Ok(8 << 20)
    );
    assert!(
        t.elapsed() < Duration::from_millis(500),
        "the paste took {:?}",
        t.elapsed()
    );
    std::thread::sleep(Duration::from_millis(100));
    let t = Instant::now();
    assert_eq!(m.write("b", b" ").map(|p| p.accepted), Ok(1));
    m.resize(
        "b",
        1,
        portable_pty::PtySize {
            rows: 30,
            cols: 100,
            pixel_width: 0,
            pixel_height: 0,
        },
    )
    .unwrap();
    m.resize(
        "stuck",
        1,
        portable_pty::PtySize {
            rows: 30,
            cols: 100,
            pixel_width: 0,
            pixel_height: 0,
        },
    )
    .unwrap();
    assert!(
        t.elapsed() < Duration::from_millis(200),
        "other input waited {:?}",
        t.elapsed()
    );
    let p = m.input_progress("stuck").unwrap();
    assert!(p.done < p.accepted, "all of it written at once: {p:?}");
    // Esc in the pane's progress strip: the rest goes.
    assert!(m.cancel_input("stuck").unwrap() > 0);
    assert!(m.input_progress("stuck").unwrap().done + (64 << 10) >= 8 << 20);
    m.kill_all();
    assert!(
        m.write("stuck", b"x").is_err(),
        "a write to an ended session"
    );
}

/// A child that never read its input and is gone: the session's input
/// thread, blocked writing to it, goes with the session.
#[test]
fn the_input_thread_goes_with_its_session_though_its_child_read_nothing() {
    let _serial = serial();
    let m = SessionManager::new();
    add(&m, "a", "w1");
    let input = m.entry("a").unwrap().input.clone();
    m.write("a", &vec![b'x'; 1 << 20]).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert!(!input.stopped(), "the child read it all");
    m.close("a");
    let deadline = Instant::now() + Duration::from_secs(3);
    while !input.stopped() {
        assert!(
            Instant::now() < deadline,
            "the input thread stayed, blocked on a gone child"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The same when the child exits by itself, its output read (the session
/// ends with it): before, the write held the sessions' lock and the
/// session's end waited for it, for ever.
#[test]
fn the_input_thread_goes_with_a_child_that_exits_without_reading() {
    let _serial = serial();
    let m = SessionManager::new();
    let (mut session, reader) = pty::spawn(
        crate::pty::test_commands::either("ping -n 2 127.0.0.1 >nul", "sleep 1"),
        24,
        80,
    )
    .expect("spawn");
    session.pending_reader = Some(reader);
    m.insert("a".into(), session);
    let input = m.entry("a").unwrap().input.clone();
    let (tx, exited) = std::sync::mpsc::channel();
    let tx = Mutex::new(tx);
    m.start(
        "a",
        |d| vec![Out::Data(d.to_vec())],
        Arc::new(move |o: Out| {
            if matches!(o, Out::Exit(_)) {
                let _ = tx.lock().unwrap().send(());
            }
        }),
        1,
    )
    .unwrap();
    m.write("a", &vec![b'x'; 8 << 20]).unwrap();
    exited
        .recv_timeout(Duration::from_secs(10))
        .expect("no exit");
    let deadline = Instant::now() + Duration::from_secs(3);
    while !input.stopped() {
        assert!(
            Instant::now() < deadline,
            "the input thread stayed, blocked on a gone child"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Resizes may arrive out of order (async commands): an older one is ignored.
#[test]
fn a_resize_older_than_the_last_applied_is_ignored() {
    let _serial = serial();
    let m = SessionManager::new();
    add(&m, "a", "w1");
    let size = |cols| portable_pty::PtySize {
        rows: 24,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };
    m.resize("a", 2, size(100)).unwrap();
    m.resize("a", 1, size(90)).unwrap();
    assert_eq!(
        m.with_session("a", |s| s.master.get_size().unwrap().cols)
            .unwrap(),
        100
    );
    m.resize("a", 3, size(110)).unwrap();
    assert_eq!(
        m.with_session("a", |s| s.master.get_size().unwrap().cols)
            .unwrap(),
        110
    );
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
    assert!(
        until_gone(&m, "a", Duration::from_secs(2)),
        "an unclaimed session still runs"
    );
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
    assert!(
        m.close_moving_to("w3").is_empty(),
        "adopted: no longer moving"
    );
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
