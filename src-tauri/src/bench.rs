//! Benchmarks of the session paths, not run by default (they take seconds):
//!
//! ```text
//! cargo test --lib bench -- --ignored --nocapture --test-threads=1
//! ```
//!
//! Each prints one `BENCH` line.
//!
//! - `input_to_a_child_that_does_not_read`: 8 MiB written to a session whose
//!   child never reads its input, while another session is typed into and
//!   prints: how long the write takes, and whether the other session stalls.
//! - `output_throughput`: a child prints 16 MiB as fast as it can; the bytes
//!   per second that reach the window's side of the IPC, and the IPC bytes
//!   sent per output byte.

use crate::echo_strip::EchoStripper;
use crate::pty;
use crate::pty::test_commands::script;
use crate::session::{Out, SessionManager, SPAWN_SERIAL};
use portable_pty::CommandBuilder;
use std::io::Write as _;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Writes `data` to session `id`'s input as the app does; returns once the call does.
fn write_input(m: &SessionManager, id: &str, data: &[u8]) {
    let _ = m.write(id, data);
}

/// Waits until what was written to session `id` has gone to its child (or
/// `limit` passes, when the rest is dropped); how long that took.
fn wait_drained(m: &SessionManager, id: &str, limit: Duration) -> Duration {
    let t0 = Instant::now();
    while t0.elapsed() < limit {
        match m.input_progress(id) {
            Ok(p) if p.done < p.accepted => std::thread::sleep(Duration::from_millis(10)),
            _ => return t0.elapsed(),
        }
    }
    let _ = m.cancel_input(id);
    t0.elapsed()
}

/// ConPTY asks for the cursor position and device attributes at start, and
/// holds the child's output until answered (xterm answers in the app).
fn answer_queries(m: &SessionManager, id: &str, data: &[u8]) {
    let asks = |q: &[u8]| data.windows(q.len()).any(|w| w == q);
    if asks(b"\x1b[6n") {
        write_input(m, id, b"\x1b[1;1R");
    }
    if asks(b"\x1b[c") {
        write_input(m, id, b"\x1b[?1;2c");
    }
}

/// Spawns `cmd` as session `id` and starts its output, transformed as the app
/// does (echo stripped; on POSIX the foreground group read with each chunk),
/// each chunk also given to `on_data`; `emit` gets what the window would.
fn add(
    m: &Arc<SessionManager>,
    id: &str,
    cmd: CommandBuilder,
    on_data: impl Fn(&[u8]) + Send + 'static,
    emit: crate::session::Emit,
) {
    let (mut session, reader) = pty::spawn(cmd, 24, 80).expect("spawn");
    session.pending_reader = Some(reader);
    m.insert(id.to_string(), session);
    let (mm, sid) = (m.clone(), id.to_string());
    let mut stripper = EchoStripper::with_log(m.echo_log(id).expect("session"));
    let mut last_pgid = None;
    let started = m
        .start(
            id,
            move |data| {
                answer_queries(&mm, &sid, data);
                on_data(data);
                #[cfg(unix)]
                let pgid = mm
                    .with_session(&sid, |s| {
                        let shell = s.killer.pid();
                        s.foreground()
                            .map(|g| (g, shell.is_some_and(|p| p as i32 == g)))
                    })
                    .ok()
                    .flatten();
                #[cfg(not(unix))]
                let pgid = None;
                pty::read_outputs(pgid, &mut last_pgid, stripper.process(data))
            },
            emit,
            1,
        )
        .expect("start");
    assert!(started);
}

fn no_emit() -> crate::session::Emit {
    Arc::new(|_| {})
}

/// The bytes the window is sent for `out`, as the app sends them: the body
/// of its channel message (output raw, the rest JSON).
fn ipc_size(out: &Out) -> usize {
    match pty::channel_message(out.clone()) {
        tauri::ipc::InvokeResponseBody::Raw(d) => d.len(),
        tauri::ipc::InvokeResponseBody::Json(j) => j.len(),
    }
}

/// An emitter that counts what the window is sent, and a window that
/// acknowledges output as soon as it arrives (on a thread of its own, as
/// acknowledgements come through a command): `on_exit` runs at the exit.
fn counting_window(
    m: &Arc<SessionManager>,
    id: &str,
    out: Arc<AtomicUsize>,
    ipc: Arc<AtomicUsize>,
    on_exit: impl Fn() + Send + Sync + 'static,
) -> crate::session::Emit {
    let (acks, parsed) = std::sync::mpsc::channel::<usize>();
    let (mm, sid) = (Arc::downgrade(m), id.to_string());
    std::thread::spawn(move || {
        while let Ok(n) = parsed.recv() {
            let Some(m) = mm.upgrade() else { return };
            m.ack(&sid, 1, n);
        }
    });
    let acks = Mutex::new(acks);
    Arc::new(move |o: Out| {
        ipc.fetch_add(ipc_size(&o), Ordering::Relaxed);
        match o {
            Out::Data(d) => {
                out.fetch_add(d.len(), Ordering::Relaxed);
                let _ = acks.lock().unwrap().send(d.len());
            }
            Out::Exit(_) => on_exit(),
            _ => {}
        }
    })
}

const MIB: usize = 1 << 20;

#[test]
#[ignore]
fn input_to_a_child_that_does_not_read() {
    let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let m = Arc::new(SessionManager::new());
    // A child that never reads its input, alive throughout.
    #[cfg(windows)]
    let stuck = script("ping -n 120 127.0.0.1 >nul");
    #[cfg(not(windows))]
    let stuck = script("sleep 12");
    add(&m, "stuck", stuck, |_| {}, no_emit());
    // Another session that prints every few milliseconds.
    #[cfg(windows)]
    let ticker = script("for /L %i in (1,1,100000) do @(echo %i & ping -n 1 127.0.0.1 >nul)");
    #[cfg(not(windows))]
    let ticker = script("i=0; while [ $i -lt 100000 ]; do i=$((i+1)); echo $i; sleep 0.01; done");
    let reads = Arc::new(Mutex::new(Vec::<Instant>::new()));
    let r = reads.clone();
    add(
        &m,
        "other",
        ticker,
        move |_| r.lock().unwrap().push(Instant::now()),
        no_emit(),
    );
    std::thread::sleep(Duration::from_millis(1500));

    // Someone types into the other session meanwhile: a key every 50 ms.
    let stop = Arc::new(AtomicBool::new(false));
    let typist = {
        let (m, stop) = (m.clone(), stop.clone());
        std::thread::spawn(move || {
            let (mut worst, mut n) = (Duration::ZERO, 0);
            while !stop.load(Ordering::SeqCst) {
                let t = Instant::now();
                write_input(&m, "other", b" ");
                worst = worst.max(t.elapsed());
                n += 1;
                std::thread::sleep(Duration::from_millis(50));
            }
            (worst, n)
        })
    };

    // 8 MiB of text lines, as a big paste.
    let line = [&[b'x'; 79][..], b"\r"].concat();
    let paste: Vec<u8> = line.iter().copied().cycle().take(8 * MIB).collect();
    let t0 = Instant::now();
    write_input(&m, "stuck", &paste);
    let returned = t0.elapsed();
    let drained = returned + wait_drained(&m, "stuck", Duration::from_secs(30));
    let window = t0 + drained;
    std::thread::sleep(Duration::from_millis(200));
    stop.store(true, Ordering::SeqCst);
    let (worst_write, writes) = typist.join().unwrap();
    let gap = {
        let reads = reads.lock().unwrap();
        let mut during: Vec<Instant> = reads
            .iter()
            .copied()
            .filter(|t| *t >= t0 && *t <= window)
            .collect();
        during.insert(0, t0);
        during.push(window);
        during
            .windows(2)
            .map(|w| w[1] - w[0])
            .max()
            .unwrap_or_default()
    };
    println!(
        "BENCH input: 8 MiB to a child that does not read: the write call returned in {returned:.2?}, \
         its input drained in {drained:.2?} ({:.2} MB/s); the other session meanwhile: slowest of {writes} \
         one-byte writes {worst_write:.2?}, longest gap in its output {gap:.2?}",
        paste.len() as f64 / 1e6 / drained.as_secs_f64(),
    );
    m.kill_all();
}

#[test]
#[ignore]
fn output_throughput() {
    let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let total = 16 * MIB;
    let path = std::env::temp_dir().join(format!("termpaper-bench-{}.txt", std::process::id()));
    {
        let line = format!(
            "{}\r\n",
            "0123456789abcdefghijklmnopqrstuvwxyz"
                .repeat(3)
                .chars()
                .take(78)
                .collect::<String>()
        );
        let mut f = std::io::BufWriter::new(std::fs::File::create(&path).unwrap());
        for _ in 0..total / line.len() {
            f.write_all(line.as_bytes()).unwrap();
        }
    }
    #[cfg(windows)]
    let printer = script(&format!("type {}", path.display()));
    #[cfg(not(windows))]
    let printer = script(&format!("cat '{}'", path.display()));

    let m = Arc::new(SessionManager::new());
    let out = Arc::new(AtomicUsize::new(0));
    let ipc = Arc::new(AtomicUsize::new(0));
    let (tx, exited) = std::sync::mpsc::channel::<()>();
    let tx = Mutex::new(tx);
    let emit = counting_window(&m, "printer", out.clone(), ipc.clone(), move || {
        let _ = tx.lock().unwrap().send(());
    });
    let t0 = Instant::now();
    add(&m, "printer", printer, |_| {}, emit);
    exited
        .recv_timeout(Duration::from_secs(300))
        .expect("the printer did not finish");
    let took = t0.elapsed();
    let (out, ipc) = (out.load(Ordering::Relaxed), ipc.load(Ordering::Relaxed));
    println!(
        "BENCH output: {:.1} MiB of output in {took:.2?}: {:.1} MB/s to the window's IPC, {:.2} IPC bytes per output byte",
        out as f64 / MIB as f64,
        out as f64 / 1e6 / took.as_secs_f64(),
        ipc as f64 / out.max(1) as f64,
    );
    let _ = std::fs::remove_file(&path);
    m.kill_all();
}

/// The same path without the console host: 64 MiB read from memory, through
/// the output transform and the session's owner, to what the window is sent.
/// What the Rust side alone can carry.
#[test]
#[ignore]
fn output_pipeline_throughput() {
    let total = 64 * MIB;
    let line =
        b"0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz012345\r\n";
    let text: Vec<u8> = line.iter().copied().cycle().take(total).collect();
    let out = Arc::new(AtomicUsize::new(0));
    let ipc = Arc::new(AtomicUsize::new(0));
    let (o, i) = (out.clone(), ipc.clone());
    let owner = crate::session::Owner::new("w1");
    owner.attach(
        Arc::new(move |out: Out| {
            i.fetch_add(ipc_size(&out), Ordering::Relaxed);
            if let Out::Data(d) = out {
                o.fetch_add(d.len(), Ordering::Relaxed);
            }
        }),
        1,
    );
    let mut stripper = EchoStripper::new();
    let mut last = None;
    let t0 = Instant::now();
    let send = owner.clone();
    pty::read_loop(
        Box::new(std::io::Cursor::new(text)),
        move |data| {
            for o in pty::read_outputs(None, &mut last, stripper.process(data)) {
                send.send(o);
            }
        },
        || {},
    )
    .join()
    .unwrap();
    let took = t0.elapsed();
    let (out, ipc) = (out.load(Ordering::Relaxed), ipc.load(Ordering::Relaxed));
    println!(
        "BENCH pipeline: {:.0} MiB from memory in {took:.2?}: {:.0} MB/s, {:.2} IPC bytes per output byte",
        out as f64 / MIB as f64,
        out as f64 / 1e6 / took.as_secs_f64(),
        ipc as f64 / out.max(1) as f64,
    );
}

/// Where a pane's spawn spends its time: the pseudo console (and its host),
/// the shell, and finding the host for the log.
#[cfg(windows)]
#[test]
#[ignore]
fn spawn_timings() {
    use portable_pty::{native_pty_system, PtySize};
    let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    for _ in 0..5 {
        let t = Instant::now();
        let before = crate::conpty_host::child_hosts();
        let snap = t.elapsed();
        let t = Instant::now();
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let open = t.elapsed();
        let t = Instant::now();
        let host = crate::conpty_host::new_host(&before, crate::conpty_host::child_hosts());
        let snap2 = t.elapsed();
        let t = Instant::now();
        let mut child = pair
            .slave
            .spawn_command(CommandBuilder::new("cmd.exe"))
            .unwrap();
        let spawn = t.elapsed();
        println!("BENCH spawn: snapshot {snap:.1?}, openpty {open:.1?}, host found {:?} in {snap2:.1?}, shell {spawn:.1?}", host.map(|h| h.name));
        let _ = child.kill();
    }
}
