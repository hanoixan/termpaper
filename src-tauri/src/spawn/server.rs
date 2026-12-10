//! The app's side of the channel: each connection is one request, answered by a `Spawner` (the
//! app opens a window; a test runs the pane in a pseudo terminal of its own), or one plain launch
//! handed over (`instance`).

use crate::spawn::channel::{Conn, Listener};
use crate::spawn::protocol::{self, Request, ToApp, ToCaller};
use std::io::{self, BufReader};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// Tells the caller how its pane ended, once: its exit status, or that it could not start.
/// Dropped untold (its window closed first), it tells an unknown exit.
pub struct ExitNotice(Option<Box<dyn FnOnce(ToCaller) + Send>>);

impl ExitNotice {
    pub fn new(tell: impl FnOnce(ToCaller) + Send + 'static) -> Self {
        Self(Some(Box::new(tell)))
    }

    /// The pane's process ended with `code` (None: unknown).
    pub fn send(mut self, code: Option<i64>) {
        if let Some(tell) = self.0.take() {
            tell(ToCaller::Exit { code });
        }
    }

    /// The pane's process could not start, for `reason`.
    pub fn fail(mut self, reason: String) {
        if let Some(tell) = self.0.take() {
            tell(ToCaller::Failed { reason });
        }
    }
}

impl Drop for ExitNotice {
    fn drop(&mut self) {
        if let Some(tell) = self.0.take() {
            tell(ToCaller::Exit { code: None });
        }
    }
}

impl std::fmt::Debug for ExitNotice {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ExitNotice")
    }
}

/// A pane opened for a request: its window, how to give it the caller's Ctrl+C (before the pane
/// exists, that cancels the request), and what to do when the caller goes before the pane exists.
pub struct Spawned {
    pub window: String,
    pub interrupt: Box<dyn Fn() + Send + Sync>,
    pub gone: Box<dyn Fn() + Send + Sync>,
}

pub trait Spawner: Send + Sync + 'static {
    /// Opens a pane for `request`; `exit` is to be sent its process's status when it ends.
    fn spawn(&self, request: Request, exit: ExitNotice) -> Result<Spawned, String>;

    /// Does what a second plain launch with `args` (the program first), from folder `cwd`, asks
    /// (the caller has been answered and is gone). By default nothing: a test's app takes `-w` only.
    fn launch(&self, _args: Vec<String>, _cwd: String) {}

    /// Returns once the terminal's launch `id` is up (`ToApp::Ready`), or why it will not be. By
    /// default at once: a test's app is up when it serves.
    fn ready(&self, _id: &str) -> Result<(), String> {
        Ok(())
    }

    /// A launch handed over for the terminal's launch `id` has been taken (`launch` returned).
    fn accepted(&self, _id: &str) {}
}

/// The most connections handled at once; past it a new one is closed at once, so a client that
/// connects in a loop, or many that never send, cannot pile up threads without limit.
const MAX_HANDLERS: usize = 64;

/// Counts one live handler; dropped when its thread ends.
struct HandlerSlot(Arc<AtomicUsize>);

impl Drop for HandlerSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Takes connections on `listener` until it fails, each on a thread of its own (at most
/// `MAX_HANDLERS` at once).
pub fn serve(listener: Listener, spawner: Arc<dyn Spawner>) -> std::thread::JoinHandle<()> {
    let live = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || loop {
        match listener.accept() {
            Ok(conn) => {
                if live.fetch_add(1, Ordering::SeqCst) >= MAX_HANDLERS {
                    live.fetch_sub(1, Ordering::SeqCst);
                    crate::applog::warn("spawn: too many connections at once; one was closed");
                    drop(conn);
                    continue;
                }
                let slot = HandlerSlot(live.clone());
                let spawner = spawner.clone();
                std::thread::spawn(move || {
                    let _slot = slot;
                    if let Err(e) = handle(conn, spawner.as_ref()) {
                        crate::applog::warn(&format!("spawn: a request failed: {e}"));
                    }
                });
            }
            Err(e) => {
                crate::applog::warn(&format!("spawn: a connection was refused: {e}"));
                // A failing listener must not spin.
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
    })
}

/// One connection: its request, answered; then, off Windows, its interrupts until it closes.
pub fn handle(conn: Conn, spawner: &dyn Spawner) -> io::Result<()> {
    let mut reader = BufReader::new(conn.try_clone()?);
    let writer = Arc::new(Mutex::new(conn));
    let request = match protocol::read_message::<_, ToApp>(&mut reader)? {
        Some(ToApp::Spawn { version, request }) if version == protocol::VERSION => request,
        Some(ToApp::Spawn { version, .. }) => return refuse(&writer, other_version(version)),
        Some(ToApp::Launch {
            version,
            args,
            cwd,
            launch_id,
        }) => {
            if version != protocol::VERSION {
                return refuse(&writer, other_version(version));
            }
            // Answered first: the launch exits at once, and the window opens meanwhile.
            protocol::write_message(&mut *crate::session::lock(&writer), &ToCaller::Launched)?;
            crate::session::lock(&writer).shutdown();
            drop(writer);
            drop(reader);
            spawner.launch(args, cwd);
            if let Some(id) = launch_id {
                spawner.accepted(&id);
            }
            return Ok(());
        }
        Some(ToApp::Ready { version, id }) => {
            if version != protocol::VERSION {
                return refuse(&writer, other_version(version));
            }
            return match spawner.ready(&id) {
                Ok(()) => {
                    protocol::write_message(&mut *crate::session::lock(&writer), &ToCaller::Ready)
                }
                Err(reason) => refuse(&writer, reason),
            };
        }
        Some(ToApp::Interrupt) | None => return Ok(()),
    };
    if let Some(why) = protocol::invalid(&request) {
        return refuse(&writer, why);
    }
    // The exit may come before the answer is out (a pane that ends at once): it waits for it.
    let gate = Arc::new(Mutex::new(Gate::default()));
    let exit = {
        let (gate, writer) = (gate.clone(), writer.clone());
        ExitNotice::new(move |message| {
            let mut g = crate::session::lock(&gate);
            if !g.accepted {
                g.early = Some(message);
                return;
            }
            drop(g);
            tell_end(&writer, &message);
        })
    };
    let spawned = match spawner.spawn(request, exit) {
        Ok(spawned) => spawned,
        Err(reason) => return refuse(&writer, reason),
    };
    protocol::write_message(
        &mut *crate::session::lock(&writer),
        &ToCaller::Accepted {
            window: spawned.window.clone(),
        },
    )?;
    let early = {
        let mut g = crate::session::lock(&gate);
        g.accepted = true;
        g.early.take()
    };
    if let Some(message) = early {
        tell_end(&writer, &message);
    }
    // A synchronous pipe runs one call at a time: a read waiting here would hold back the exit's
    // write. Windows has no -w, so no interrupts to read.
    if cfg!(windows) {
        return Ok(());
    }
    loop {
        match protocol::read_message::<_, ToApp>(&mut reader) {
            Ok(Some(ToApp::Interrupt)) => (spawned.interrupt)(),
            Ok(Some(_)) => {}
            // The caller has gone (or its end failed): a pane not yet started is not wanted.
            Ok(None) | Err(_) => {
                (spawned.gone)();
                return Ok(());
            }
        }
    }
}

/// Whether the answer is out, and an exit that came before it.
#[derive(Default)]
struct Gate {
    accepted: bool,
    early: Option<ToCaller>,
}

/// The pane's end (its exit, or its failure to start): the connection's last message.
fn tell_end(writer: &Mutex<Conn>, message: &ToCaller) {
    let mut out = crate::session::lock(writer);
    // A caller that has gone (closed its terminal) has no one to tell: nothing to report.
    let _ = protocol::write_message(&mut *out, message);
    out.shutdown();
}

fn other_version(version: u32) -> String {
    format!(
        "this Termpaper speaks version {}, not {version}: run the same Termpaper",
        protocol::VERSION
    )
}

fn refuse(writer: &Mutex<Conn>, reason: String) -> io::Result<()> {
    protocol::write_message(
        &mut *crate::session::lock(writer),
        &ToCaller::Refused { reason },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spawn::channel::{self, Channel};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    /// A spawner that hands each request's exit notice to the test, or refuses, or ends at once.
    struct Fake {
        mode: &'static str,
        notices: Mutex<mpsc::Sender<(Request, ExitNotice)>>,
        interrupts: Arc<AtomicUsize>,
        launches: Launches,
    }

    /// The plain launches the fake app was handed: their arguments and folders.
    type Launches = Arc<Mutex<Vec<(Vec<String>, String)>>>;

    impl Spawner for Fake {
        fn launch(&self, args: Vec<String>, cwd: String) {
            self.launches.lock().unwrap().push((args, cwd));
        }
        fn accepted(&self, id: &str) {
            let mut launches = self.launches.lock().unwrap();
            assert!(!launches.is_empty(), "taken after the launch ran");
            launches.push((vec![format!("accepted {id}")], String::new()));
        }

        fn spawn(&self, request: Request, exit: ExitNotice) -> Result<Spawned, String> {
            match self.mode {
                "refuse" => return Err("no windows today".into()),
                "at once" => exit.send(Some(4)),
                _ => crate::session::lock(&self.notices)
                    .send((request, exit))
                    .unwrap(),
            }
            let interrupts = self.interrupts.clone();
            Ok(Spawned {
                window: "w".into(),
                interrupt: Box::new(move || {
                    interrupts.fetch_add(1, Ordering::SeqCst);
                }),
                gone: Box::new(|| {}),
            })
        }
    }

    struct Setup {
        channel: Channel,
        notices: mpsc::Receiver<(Request, ExitNotice)>,
        interrupts: Arc<AtomicUsize>,
        launches: Launches,
    }

    impl Drop for Setup {
        fn drop(&mut self) {
            self.channel.remove();
        }
    }

    fn serve_fake(name: &str, mode: &'static str) -> Setup {
        let profile =
            std::env::temp_dir().join(format!("termpaper-server-{name}-{}", std::process::id()));
        let channel = channel::channel_in(&channel::tests::test_runtime(), Some(&profile));
        let listener = channel::Listener::bind(&channel).unwrap();
        let (tx, notices) = mpsc::channel();
        let interrupts = Arc::new(AtomicUsize::new(0));
        let launches = Launches::default();
        serve(
            listener,
            Arc::new(Fake {
                mode,
                notices: Mutex::new(tx),
                interrupts: interrupts.clone(),
                launches: launches.clone(),
            }),
        );
        Setup {
            channel,
            notices,
            interrupts,
            launches,
        }
    }

    fn request() -> Request {
        Request {
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
            command: vec!["top".into()],
            wait: true,
            ..Request::default()
        }
    }

    fn send(conn: &mut Conn, message: &ToApp) {
        protocol::write_message(conn, message).unwrap();
    }

    fn next(reader: &mut BufReader<Conn>) -> Option<ToCaller> {
        protocol::read_message(reader).unwrap()
    }

    fn open(setup: &Setup) -> (Conn, BufReader<Conn>) {
        let conn = channel::connect(&setup.channel).unwrap();
        let reader = BufReader::new(conn.try_clone().unwrap());
        (conn, reader)
    }

    #[test]
    fn a_request_is_accepted_and_its_exit_follows() {
        let setup = serve_fake("exit", "keep");
        let (mut conn, mut reader) = open(&setup);
        send(
            &mut conn,
            &ToApp::Spawn {
                version: protocol::VERSION,
                request: request(),
            },
        );
        assert_eq!(
            next(&mut reader),
            Some(ToCaller::Accepted { window: "w".into() })
        );
        let (got, exit) = setup.notices.recv().unwrap();
        assert_eq!(got, request());
        exit.send(Some(3));
        assert_eq!(next(&mut reader), Some(ToCaller::Exit { code: Some(3) }));
    }

    #[test]
    fn a_pane_that_ends_at_once_is_still_answered_first() {
        let setup = serve_fake("early", "at once");
        let (mut conn, mut reader) = open(&setup);
        send(
            &mut conn,
            &ToApp::Spawn {
                version: protocol::VERSION,
                request: request(),
            },
        );
        assert_eq!(
            next(&mut reader),
            Some(ToCaller::Accepted { window: "w".into() })
        );
        assert_eq!(next(&mut reader), Some(ToCaller::Exit { code: Some(4) }));
    }

    #[test]
    fn a_pane_gone_unstarted_tells_an_unknown_exit() {
        let setup = serve_fake("dropped", "keep");
        let (mut conn, mut reader) = open(&setup);
        send(
            &mut conn,
            &ToApp::Spawn {
                version: protocol::VERSION,
                request: request(),
            },
        );
        assert!(matches!(next(&mut reader), Some(ToCaller::Accepted { .. })));
        drop(setup.notices.recv().unwrap());
        assert_eq!(next(&mut reader), Some(ToCaller::Exit { code: None }));
    }

    #[test]
    fn a_refusal_is_said_and_nothing_hangs() {
        let setup = serve_fake("refuse", "refuse");
        let (mut conn, mut reader) = open(&setup);
        send(
            &mut conn,
            &ToApp::Spawn {
                version: protocol::VERSION,
                request: request(),
            },
        );
        assert_eq!(
            next(&mut reader),
            Some(ToCaller::Refused {
                reason: "no windows today".into()
            })
        );
    }

    #[test]
    fn another_version_or_a_bad_request_is_refused() {
        let setup = serve_fake("version", "keep");
        let (mut conn, mut reader) = open(&setup);
        send(
            &mut conn,
            &ToApp::Spawn {
                version: 99,
                request: request(),
            },
        );
        assert!(
            matches!(next(&mut reader), Some(ToCaller::Refused { reason }) if reason.contains("version"))
        );
        let (mut conn, mut reader) = open(&setup);
        let mut bad = request();
        bad.cwd = "relative".into();
        send(
            &mut conn,
            &ToApp::Spawn {
                version: protocol::VERSION,
                request: bad,
            },
        );
        assert!(matches!(next(&mut reader), Some(ToCaller::Refused { .. })));
        assert!(setup.notices.try_recv().is_err(), "nothing was spawned");
    }

    #[test]
    fn a_plain_launch_is_answered_and_handed_to_the_app() {
        let setup = serve_fake("launch", "keep");
        let (mut conn, mut reader) = open(&setup);
        let args = vec!["termpaper".to_string(), "--shell".into(), "zsh".into()];
        send(
            &mut conn,
            &ToApp::Launch {
                version: protocol::VERSION,
                args: args.clone(),
                cwd: "/work".into(),
                launch_id: Some("l2".into()),
            },
        );
        assert_eq!(next(&mut reader), Some(ToCaller::Launched));
        assert_eq!(next(&mut reader), None, "the connection ends there");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while setup.launches.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        while setup.launches.lock().unwrap().len() < 2 && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(
            *setup.launches.lock().unwrap(),
            vec![
                (args, "/work".into()),
                (vec!["accepted l2".to_string()], String::new())
            ]
        );
        assert!(setup.notices.try_recv().is_err(), "no -w pane");
    }

    #[test]
    fn a_ready_probe_is_answered_once_the_app_is_up() {
        /// An app that is up once the test says so.
        struct Starting(Mutex<mpsc::Receiver<Result<(), String>>>);
        impl Spawner for Starting {
            fn spawn(&self, _: Request, _: ExitNotice) -> Result<Spawned, String> {
                Err("no".into())
            }
            fn ready(&self, id: &str) -> Result<(), String> {
                assert_eq!(id, "l1");
                self.0.lock().unwrap().recv().unwrap()
            }
        }
        let profile =
            std::env::temp_dir().join(format!("termpaper-server-ready-{}", std::process::id()));
        let channel = channel::channel_in(&channel::tests::test_runtime(), Some(&profile));
        let (up, waiting) = mpsc::channel();
        serve(
            channel::Listener::bind(&channel).unwrap(),
            Arc::new(Starting(Mutex::new(waiting))),
        );
        let ask = || {
            let mut conn = channel::connect(&channel).unwrap();
            let reader = BufReader::new(conn.try_clone().unwrap());
            send(
                &mut conn,
                &ToApp::Ready {
                    version: protocol::VERSION,
                    id: "l1".into(),
                },
            );
            let (tx, rx) = mpsc::channel();
            std::thread::spawn(move || {
                let mut reader = reader;
                tx.send(next(&mut reader)).unwrap();
            });
            rx
        };
        let answer = ask();
        assert!(
            answer
                .recv_timeout(std::time::Duration::from_millis(300))
                .is_err(),
            "not before the app is up"
        );
        up.send(Ok(())).unwrap();
        assert_eq!(answer.recv().unwrap(), Some(ToCaller::Ready));
        let answer = ask();
        up.send(Err("no display".into())).unwrap();
        assert_eq!(
            answer.recv().unwrap(),
            Some(ToCaller::Refused {
                reason: "no display".into()
            })
        );
        channel.remove();
    }

    #[test]
    fn a_launch_of_another_version_is_refused() {
        let setup = serve_fake("launch-version", "keep");
        let (mut conn, mut reader) = open(&setup);
        send(
            &mut conn,
            &ToApp::Launch {
                version: 99,
                args: vec!["termpaper".into()],
                cwd: "/".into(),
                launch_id: None,
            },
        );
        assert!(
            matches!(next(&mut reader), Some(ToCaller::Refused { reason }) if reason.contains("version"))
        );
        assert!(setup.launches.lock().unwrap().is_empty());
    }

    #[test]
    #[cfg_attr(windows, ignore = "Windows has no -w: its callers send no interrupts")]
    fn interrupts_reach_the_pane() {
        let setup = serve_fake("interrupt", "keep");
        let (mut conn, mut reader) = open(&setup);
        send(
            &mut conn,
            &ToApp::Spawn {
                version: protocol::VERSION,
                request: request(),
            },
        );
        assert!(matches!(next(&mut reader), Some(ToCaller::Accepted { .. })));
        let (_, exit) = setup.notices.recv().unwrap();
        send(&mut conn, &ToApp::Interrupt);
        send(&mut conn, &ToApp::Interrupt);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while setup.interrupts.load(Ordering::SeqCst) < 2 && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(setup.interrupts.load(Ordering::SeqCst), 2);
        exit.send(Some(130));
        assert_eq!(next(&mut reader), Some(ToCaller::Exit { code: Some(130) }));
    }
}
