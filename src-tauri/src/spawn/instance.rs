//! One Termpaper app per user: a plain launch (`termpaper`, `termpaper --shell X`) while the app
//! runs hands its arguments and folder to it over the user's channel (`ToApp::Launch`), and exits;
//! the app does what a second launch asks (`handle_new_instance`). The first launch claims the
//! channel by listening on it, before it opens anything: of two launches at once, one listens and
//! the other finds it. No session bus, no other mechanism, on any platform.

use crate::spawn::channel::{self, Channel, Conn, Listener};
use crate::spawn::protocol::{self, ToApp, ToCaller};
use std::io::{self, BufReader};
use std::time::{Duration, Instant};

/// What a launch found on the user's channel.
pub enum Claim {
    /// No app listened: this run is the app, and listens with this.
    Listen(Listener),
    /// An app listens: the connection to it.
    Running(Conn),
    /// Neither: the channel cannot be had (a folder not the user's; on Windows, a pipe of the
    /// launch's elevation another program holds), so this run is an app of its own that hears no
    /// later launch.
    Neither(io::Error),
}

impl std::fmt::Debug for Claim {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Claim::Listen(_) => f.write_str("Listen"),
            Claim::Running(_) => f.write_str("Running"),
            Claim::Neither(e) => write!(f, "Neither({e})"),
        }
    }
}

/// How long a launch tries for the channel while it is changing hands (an app that just took it
/// and does not answer yet, or one that is going away).
pub const PATIENCE: Duration = Duration::from_secs(3);

/// Listens on `channel`, else connects to the app listening there; tried again for `patience`
/// while neither works because the channel is changing hands.
pub fn claim(channel: &Channel, patience: Duration) -> Claim {
    let deadline = Instant::now() + patience;
    loop {
        let why = match Listener::bind(channel) {
            Ok(listener) => return Claim::Listen(listener),
            Err(e) if channel::taken(&e) => match channel::connect(channel) {
                Ok(conn) => return Claim::Running(conn),
                Err(e) if channel::nobody_listens(&e) => e,
                Err(e) => return Claim::Neither(e),
            },
            Err(e) => return Claim::Neither(e),
        };
        if Instant::now() >= deadline {
            return Claim::Neither(why);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Why a launch's hand-over came to nothing (`forward`).
#[derive(Debug, PartialEq)]
pub enum Handover {
    /// The app's end was reset before it answered: it went away without reading the launch (an app
    /// quitting, its listener closed with the launch still waiting to be taken). The channel is
    /// changing hands: the launch claims it again.
    Gone,
    /// Why the app did not take it.
    Failed(String),
}

impl std::fmt::Display for Handover {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Handover::Gone => {
                f.write_str("the running Termpaper went away without taking the launch")
            }
            Handover::Failed(why) => f.write_str(why),
        }
    }
}

/// Whether a failure on the connection says the app's end closed before it read the launch.
fn gone(e: &io::Error) -> bool {
    matches!(
        e.kind(),
        io::ErrorKind::ConnectionReset | io::ErrorKind::BrokenPipe
    )
}

/// Hands a launch's `args` (the program first) and folder `cwd` to the app at the other end of
/// `conn`; Ok once the app has taken them.
pub fn forward(
    conn: Conn,
    args: Vec<String>,
    cwd: String,
    launch_id: Option<String>,
) -> Result<(), Handover> {
    let mut reader = BufReader::new(
        conn.try_clone()
            .map_err(|e| Handover::Failed(e.to_string()))?,
    );
    let mut writer = conn;
    let launch = ToApp::Launch {
        version: protocol::VERSION,
        args,
        cwd,
        launch_id,
    };
    protocol::write_message(&mut writer, &launch).map_err(|e| {
        if gone(&e) {
            Handover::Gone
        } else {
            Handover::Failed(format!("cannot reach the running Termpaper: {e}"))
        }
    })?;
    match protocol::read_message::<_, ToCaller>(&mut reader) {
        Ok(Some(ToCaller::Launched)) => Ok(()),
        Ok(Some(ToCaller::Refused { reason })) => Err(Handover::Failed(format!(
            "the running Termpaper refused: {reason}"
        ))),
        Ok(_) => Err(Handover::Failed(
            "the running Termpaper did not answer (an older one?)".into(),
        )),
        // Reset, not closed: the app never read the launch (it answers before it closes).
        Err(e) if gone(&e) => Err(Handover::Gone),
        Err(e) => Err(Handover::Failed(format!(
            "the running Termpaper's answer could not be read: {e}"
        ))),
    }
}

/// This launch's arguments and folder, as `forward` sends them.
pub fn this_launch() -> (Vec<String>, String) {
    let args = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir()
        .map(|d| d.to_string_lossy().into_owned())
        .unwrap_or_default();
    (args, cwd)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spawn::protocol::Request;
    use crate::spawn::server::{self, ExitNotice, Spawned, Spawner};
    use std::sync::{Arc, Barrier, Mutex};

    fn test_channel(name: &str) -> Channel {
        let profile =
            std::env::temp_dir().join(format!("termpaper-instance-{name}-{}", std::process::id()));
        channel::channel_in(&channel::tests::test_runtime(), Some(&profile))
    }

    /// An app that takes launches only.
    #[derive(Default)]
    struct App(Mutex<Vec<(Vec<String>, String)>>);

    impl Spawner for App {
        fn spawn(&self, _: Request, _: ExitNotice) -> Result<Spawned, String> {
            Err("no -w here".into())
        }
        fn launch(&self, args: Vec<String>, cwd: String) {
            self.0.lock().unwrap().push((args, cwd));
        }
    }

    fn wait_for(app: &App, n: usize) -> Vec<(Vec<String>, String)> {
        let deadline = Instant::now() + Duration::from_secs(5);
        while app.0.lock().unwrap().len() < n && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        app.0.lock().unwrap().clone()
    }

    #[test]
    fn the_first_launch_listens_and_the_next_hands_over_its_arguments_and_folder() {
        let ch = test_channel("forward");
        let Claim::Listen(listener) = claim(&ch, PATIENCE) else {
            panic!("the first launch listens");
        };
        let app = Arc::new(App::default());
        server::serve(listener, app.clone());
        let Claim::Running(conn) = claim(&ch, PATIENCE) else {
            panic!("the second finds the first");
        };
        let args = vec!["termpaper".to_string(), "--shell".into(), "zsh".into()];
        forward(conn, args.clone(), "/work".into(), None).unwrap();
        assert_eq!(wait_for(&app, 1), vec![(args, "/work".to_string())]);
        ch.remove();
    }

    /// `n` launches at once on `ch`: how many listened (the one that does serves `serve_after`
    /// later, as the app serves from its setup), how many found it and handed their launch over,
    /// and what else happened.
    fn launches_at_once(
        ch: &Channel,
        n: usize,
        serve_after: Duration,
    ) -> (usize, usize, Vec<String>) {
        let barrier = Arc::new(Barrier::new(n));
        let app = Arc::new(App::default());
        let claims: Vec<_> = (0..n)
            .map(|_| {
                let (ch, barrier, app) = (ch.clone(), barrier.clone(), app.clone());
                std::thread::spawn(move || {
                    barrier.wait();
                    // As a launch does (lib.rs `claim_or_hand_over`): an app gone before it took the
                    // launch, and the channel is claimed again.
                    loop {
                        return match claim(&ch, PATIENCE) {
                            Claim::Listen(listener) => {
                                std::thread::sleep(serve_after);
                                server::serve(listener, app);
                                Ok(true)
                            }
                            Claim::Running(conn) => {
                                match forward(conn, vec!["termpaper".into()], "/".into(), None) {
                                    Err(Handover::Gone) => continue,
                                    done => done.map(|()| false).map_err(|e| e.to_string()),
                                }
                            }
                            other => Err(format!("{other:?}")),
                        };
                    }
                })
            })
            .collect();
        let (mut listened, mut found, mut other) = (0, 0, Vec::new());
        for c in claims {
            match c.join().unwrap() {
                Ok(true) => listened += 1,
                Ok(false) => found += 1,
                Err(e) => other.push(e),
            }
        }
        assert_eq!(
            wait_for(&app, found).len(),
            found,
            "each launch handed over"
        );
        (listened, found, other)
    }

    #[test]
    fn of_launches_at_once_one_listens_and_the_others_find_it() {
        let ch = test_channel("race");
        assert_eq!(launches_at_once(&ch, 8, Duration::ZERO), (1, 7, Vec::new()));
        ch.remove();
    }

    #[test]
    fn launches_while_the_first_is_still_starting_wait_for_it() {
        // More than one waits on the channel while the app has not served yet (Windows: an
        // instance each), and none gives up.
        let ch = test_channel("slow-race");
        assert_eq!(
            launches_at_once(&ch, 6, Duration::from_millis(1500)),
            (1, 5, Vec::new())
        );
        ch.remove();
    }

    #[test]
    fn more_launches_than_waiting_places_while_the_first_starts_wait_too() {
        // Ten at once, the first serving late: on Windows, more than its instances made at bind
        // (the rest wait on a busy pipe until the first serves).
        let ch = test_channel("busy-race");
        assert_eq!(
            launches_at_once(&ch, 10, Duration::from_millis(1500)),
            (1, 9, Vec::new())
        );
        ch.remove();
    }

    #[test]
    #[cfg(unix)]
    fn of_launches_at_once_on_a_socket_left_behind_one_listens() {
        for round in 0..5 {
            let ch = test_channel(&format!("stale-race-{round}"));
            drop(Listener::bind(&ch).unwrap());
            assert_eq!(
                launches_at_once(&ch, 8, Duration::ZERO),
                (1, 7, Vec::new()),
                "round {round}"
            );
            ch.remove();
        }
    }

    #[test]
    fn an_app_that_closes_unanswered_is_an_error() {
        let ch = test_channel("mute");
        let Claim::Listen(listener) = claim(&ch, PATIENCE) else {
            panic!("listens");
        };
        // It reads the launch (past the connections that only look whether it listens), and closes.
        let mute = std::thread::spawn(move || loop {
            let conn = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            if let Ok(Some(ToApp::Launch { .. })) = protocol::read_message::<_, ToApp>(&mut reader)
            {
                return;
            }
        });
        let Claim::Running(conn) = claim(&ch, PATIENCE) else {
            panic!("finds it");
        };
        let e = forward(conn, vec!["termpaper".into()], "/".into(), None).unwrap_err();
        assert!(e.to_string().contains("did not answer"), "{e}");
        mute.join().unwrap();
        ch.remove();
    }

    #[test]
    fn an_app_gone_before_it_takes_the_launch_is_told_apart() {
        // Its listener closed with the launch still waiting: the launch's end is reset.
        let ch = test_channel("gone");
        let Claim::Listen(listener) = claim(&ch, PATIENCE) else {
            panic!("listens");
        };
        let Claim::Running(conn) = claim(&ch, PATIENCE) else {
            panic!("finds it");
        };
        drop(listener);
        let e = forward(conn, vec!["termpaper".into()], "/".into(), None).unwrap_err();
        assert_eq!(e, Handover::Gone, "{e}");
        // And the channel is the next launch's.
        assert!(matches!(claim(&ch, PATIENCE), Claim::Listen(_)));
        ch.remove();
    }

    #[test]
    #[cfg(unix)]
    fn a_socket_left_by_a_gone_app_is_claimed() {
        let ch = test_channel("stale");
        drop(Listener::bind(&ch).unwrap());
        assert!(matches!(claim(&ch, PATIENCE), Claim::Listen(_)));
        ch.remove();
    }

    #[test]
    fn this_launch_is_this_process() {
        let (args, cwd) = this_launch();
        assert!(!args.is_empty());
        assert_eq!(
            std::path::PathBuf::from(cwd),
            std::env::current_dir().unwrap()
        );
    }
}
