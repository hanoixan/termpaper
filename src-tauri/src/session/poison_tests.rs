use super::*;
use std::time::Duration;

fn poison<T: Send + Sync + 'static>(what: Arc<T>, lock: impl FnOnce(&T) + Send + 'static) {
    let _ = std::thread::spawn(move || {
        lock(&what);
    })
    .join();
}

#[test]
fn the_sessions_go_on_after_a_panic_holding_their_locks() {
    let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let m = Arc::new(SessionManager::new());
    let (mut session, reader) =
        pty::spawn(crate::pty::test_commands::long_running(), 24, 80).expect("spawn");
    session.pending_reader = Some(reader);
    session.owner = Owner::new("w1");
    m.insert("a".into(), session);
    let owner = m.with_session("a", |s| s.owner.clone()).unwrap();

    poison(m.clone(), |m| {
        let _sessions = m.sessions.lock();
        let _ended = m.ended.lock();
        panic!("poisoning the session maps");
    });
    poison(m.clone(), |m| {
        let entry = m
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get("a")
            .cloned()
            .unwrap();
        let _pty = entry.pty.lock();
        panic!("poisoning a session");
    });
    poison(Arc::new(owner.clone()), |o| {
        let _state = o.0.state.lock();
        panic!("poisoning an owner");
    });
    assert!(m.sessions.is_poisoned() && m.ended.is_poisoned() && owner.0.state.is_poisoned());

    assert_eq!(m.ids(), vec!["a".to_string()]);
    assert_eq!(m.write("a", b"x").map(|p| p.accepted), Ok(1));
    assert!(m
        .resize(
            "a",
            1,
            portable_pty::PtySize {
                rows: 30,
                cols: 90,
                pixel_width: 0,
                pixel_height: 0
            }
        )
        .is_ok());
    m.release("a", None, Duration::from_secs(60)).unwrap();
    m.adopt("a", "w2").unwrap();
    assert!(!owner.send(Out::Data(b"held".to_vec())));
    m.ack("a", 0, 1);
    assert!(m.close_owned_by("w1").is_empty());
    assert_eq!(m.close_owned_by("w2"), vec!["a".to_string()]);
    assert!(m.ids().is_empty());
    m.kill_all();
}

/// A transform for the tick tests: holds a trailing `^` of each read (as the echo stripper does with a
/// reply remembered), says so through `wanted`, and gives it back at an idle tick only after `ticks`
/// of them, and always at the end of the output.
fn holding_caret(
    wanted: Arc<std::sync::atomic::AtomicBool>,
    ticks: usize,
    log: Arc<Mutex<Vec<&'static str>>>,
) -> impl FnMut(Chunk) -> Vec<Out> + Send + 'static {
    let mut held: Vec<u8> = Vec::new();
    let mut seen = 0;
    move |chunk| {
        let out = match chunk {
            Chunk::Data(d) => {
                // What is held goes out with more output; a read with ^ keeps the rest from its last ^.
                let mut d = [std::mem::take(&mut held).as_slice(), d].concat();
                if let Some(at) = d.iter().rposition(|&b| b == b'^') {
                    held = d.split_off(at);
                }
                vec![Out::Data(d)]
            }
            Chunk::Idle => {
                log.lock().unwrap().push("idle");
                seen += 1;
                if !held.is_empty() && seen >= ticks {
                    vec![Out::Data(std::mem::take(&mut held))]
                } else {
                    Vec::new()
                }
            }
            Chunk::End => {
                log.lock().unwrap().push("end");
                if held.is_empty() {
                    Vec::new()
                } else {
                    vec![Out::Data(std::mem::take(&mut held))]
                }
            }
        };
        wanted.store(!held.is_empty(), std::sync::atomic::Ordering::SeqCst);
        out
    }
}

/// A ticking session, what it sent and what its transform logged.
type Ticking = (
    SessionManager,
    Arc<Mutex<Vec<Out>>>,
    Arc<Mutex<Vec<&'static str>>>,
);

fn tick_session(cmd: portable_pty::CommandBuilder, ticks: usize) -> Ticking {
    let m = SessionManager::new();
    let (mut session, reader) = pty::spawn(cmd, 24, 80).expect("spawn");
    session.pending_reader = Some(reader);
    m.insert("t".into(), session);
    let got = Arc::new(Mutex::new(Vec::<Out>::new()));
    let sink = got.clone();
    let emit: Emit = Arc::new(move |out: Out| sink.lock().unwrap().push(out));
    let wanted = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let log = Arc::new(Mutex::new(Vec::new()));
    let transform = holding_caret(wanted.clone(), ticks, log.clone());
    let ticks = Ticks {
        every: Duration::from_millis(20),
        wanted,
    };
    assert!(m
        .start_with_ticks("t", transform, Some(ticks), emit, 1)
        .unwrap());
    (m, got, log)
}

fn data_of(outs: &[Out]) -> String {
    outs.iter()
        .filter_map(|o| {
            if let Out::Data(d) = o {
                Some(String::from_utf8_lossy(d).to_string())
            } else {
                None
            }
        })
        .collect()
}

/// While the transform holds something, it gets idle ticks, and what it gives goes out like output;
/// while it holds nothing, it gets none.
#[test]
fn a_held_byte_gets_idle_ticks_and_nothing_else_does() {
    let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    let (m, got, log) = tick_session(
        crate::pty::test_commands::script("<nul set /p \"=hi ^\"& ping -n 30 127.0.0.1 >nul"),
        3,
    );
    #[cfg(not(windows))]
    let (m, got, log) = tick_session(
        crate::pty::test_commands::script("printf 'hi ^'; sleep 30"),
        3,
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !data_of(&got.lock().unwrap()).contains('^') {
        assert!(
            std::time::Instant::now() < deadline,
            "the held ^ never came: {:?}",
            data_of(&got.lock().unwrap())
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    let ticks = log.lock().unwrap().len();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(
        log.lock().unwrap().len(),
        ticks,
        "idle ticks went on with nothing held"
    );
    m.kill_all();
}

/// Output that ends while a byte is held: the end gives it back, before the exit, and no idle tick
/// sends anything after the exit.
#[test]
fn a_held_byte_goes_out_before_the_exit_and_nothing_after() {
    let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    let (_m, got, log) = tick_session(
        crate::pty::test_commands::script("<nul set /p \"=hi ^\""),
        usize::MAX,
    );
    #[cfg(not(windows))]
    let (_m, got, log) = tick_session(
        crate::pty::test_commands::script("printf 'hi ^'"),
        usize::MAX,
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !got
        .lock()
        .unwrap()
        .iter()
        .any(|o| matches!(o, Out::Exit(_)))
    {
        assert!(std::time::Instant::now() < deadline, "no exit within 5 s");
        std::thread::sleep(Duration::from_millis(10));
    }
    std::thread::sleep(Duration::from_millis(200));
    let outs = got.lock().unwrap().clone();
    let exit = outs.iter().position(|o| matches!(o, Out::Exit(_))).unwrap();
    assert_eq!(
        exit,
        outs.len() - 1,
        "output after the exit: {:?}",
        &outs[exit..]
    );
    assert!(
        data_of(&outs).contains('^'),
        "the held ^ was lost: {:?}",
        data_of(&outs)
    );
    assert_eq!(log.lock().unwrap().last(), Some(&"end"));
}
