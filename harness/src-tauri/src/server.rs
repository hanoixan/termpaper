//! The harness's listener: 127.0.0.1 on a free port, with the run's token. Each Termpaper it starts
//! connects back here (a restarted one again); the newest connection is the one requests go to. What
//! Termpaper tells (hello, its log lines, its windows' pages ready and gone) goes to the run's sink,
//! which logs it and shows it. Should Termpaper recycle a window's page (recycle.rs, past its memory
//! threshold) while a request waits, the page that was to answer is gone: the request fails at once,
//! saying so, instead of waiting out its timeout.

use serde_json::{json, Value};
use std::net::TcpListener;
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};
use termpaper_harness_protocol::{self as wire, Handler, Peer, RpcError};

/// Where what Termpaper tells goes: an event's type and fields.
pub type Sink = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// What a request lost to a recycle answers.
pub const RELOADED: &str = "the window's page reloaded (recycle)";

/// The window a Termpaper log line says is being recycled (recycle.rs: "recycle: window <label>'s page
/// at <n> MB: its process ended, ..."), if it says that.
pub fn recycled_window(line: &str) -> Option<&str> {
    let rest = line.split_once("recycle: window ")?.1;
    let (label, after) = rest.split_once("'s page at ")?;
    (after.contains("its process ended") && !label.is_empty() && !label.contains(' '))
        .then_some(label)
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Default)]
struct State {
    peer: Option<Peer>,
    /// Termpaper's hello: its version, pid, platform, profile and program.
    hello: Option<Value>,
    /// The windows whose page listens, in the order they became ready.
    ready: Vec<String>,
    /// The newest connection's number: what an older one tells changes nothing here.
    current: u64,
}

pub struct Link {
    pub token: String,
    pub url: String,
    state: Mutex<State>,
    changed: Condvar,
    sink: Sink,
    /// What hello is answered with: the check list's name and the run's folder.
    welcome: Value,
}

impl Link {
    /// Binds the listener and accepts connections from then on.
    pub fn listen(sink: Sink, welcome: Value) -> Result<Arc<Link>, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("cannot listen on 127.0.0.1: {e}"))?;
        let address = listener.local_addr().map_err(|e| e.to_string())?;
        let link = Arc::new(Link {
            token: wire::new_token()?,
            url: wire::url_of(address),
            state: Mutex::default(),
            changed: Condvar::new(),
            sink,
            welcome,
        });
        let weak = Arc::downgrade(&link);
        std::thread::Builder::new()
            .name("harness-listener".into())
            .spawn(move || accept_all(listener, weak))
            .map_err(|e| e.to_string())?;
        Ok(link)
    }

    pub fn connected(&self) -> bool {
        lock(&self.state).peer.as_ref().is_some_and(Peer::is_open)
    }

    pub fn hello(&self) -> Option<Value> {
        lock(&self.state).hello.clone()
    }

    pub fn ready(&self) -> Vec<String> {
        lock(&self.state).ready.clone()
    }

    /// The window that became ready last, other than the main one.
    pub fn newest_window(&self) -> Option<String> {
        lock(&self.state)
            .ready
            .iter()
            .rev()
            .find(|l| *l != "main")
            .cloned()
    }

    /// Forgets which windows were ready, the connection kept: Termpaper restarting in place (Linux,
    /// macOS: its program executed in its own process), whose next image connects anew.
    pub fn forget_ready(&self) {
        lock(&self.state).ready.clear();
    }

    /// Forgets the connection's state, before Termpaper starts again.
    pub fn reset(&self) {
        let mut state = lock(&self.state);
        if let Some(peer) = state.peer.take() {
            peer.close();
        }
        state.hello = None;
        state.ready.clear();
    }

    pub fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        let peer = lock(&self.state)
            .peer
            .clone()
            .ok_or_else(|| RpcError::new(wire::code::CLOSED, "Termpaper is not connected"))?;
        peer.request(method, params, timeout)
    }

    /// Waits until window `label`'s page listens; whether it does.
    pub fn wait_ready(&self, label: &str, timeout: Duration) -> bool {
        let until = Instant::now() + timeout;
        let mut state = lock(&self.state);
        loop {
            if state.ready.iter().any(|l| l == label) {
                return true;
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            state = self
                .changed
                .wait_timeout(state, left)
                .unwrap_or_else(|p| p.into_inner())
                .0;
        }
    }

    /// A new connection, which is the current one from now on: its number.
    fn begin(&self) -> u64 {
        let mut state = lock(&self.state);
        state.current += 1;
        state.current
    }

    fn is_current(&self, generation: u64) -> bool {
        lock(&self.state).current == generation
    }

    /// Connection `generation` is up: its peer is the one requests go to, unless a newer connection
    /// began while it was starting (two upgrades on their own threads can finish out of order), when it
    /// is closed instead.
    fn connected_now(&self, generation: u64, peer: Peer) {
        let mut state = lock(&self.state);
        if state.current != generation {
            drop(state);
            peer.close();
            return;
        }
        // Its pump already runs: what it has told is kept (`reset` forgets the last run's before a start).
        if let Some(old) = state.peer.replace(peer) {
            old.close();
        }
        drop(state);
        self.changed.notify_all();
        (self.sink)("termpaper.connected", json!({}));
    }
}

fn accept_all(listener: TcpListener, link: Weak<Link>) {
    for stream in listener.incoming() {
        let Some(link) = link.upgrade() else {
            return;
        };
        let Ok(stream) = stream else {
            continue;
        };
        // The upgrade (with its token check) is read off this thread, so a slow client holds up no other.
        std::thread::spawn(move || match wire::accept(stream, &link.token) {
            Ok(socket) => {
                let generation = link.begin();
                let from = Arc::new(FromTermpaper(Arc::downgrade(&link), generation));
                match Peer::start(socket, from) {
                    Ok(peer) => link.connected_now(generation, peer),
                    Err(e) => (link.sink)("termpaper.refused", json!({ "why": e })),
                }
            }
            Err(e) => (link.sink)("termpaper.refused", json!({ "why": e })),
        });
    }
}

/// What a Termpaper's connection tells, and the connection's number. What a connection no longer the
/// newest tells (a Termpaper on its way out, as a restart replaces it) is logged as such and changes
/// nothing: not the windows ready, not the hello, not whether Termpaper is connected.
struct FromTermpaper(Weak<Link>, u64);

impl Handler for FromTermpaper {
    fn request(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let link = self.0.upgrade().ok_or("the harness is going")?;
        match method {
            "hello" if !link.is_current(self.1) => {
                (link.sink)("termpaper.previous.hello", params);
                Ok(link.welcome.clone())
            }
            "hello" => {
                lock(&link.state).hello = Some(params.clone());
                (link.sink)("termpaper.hello", params);
                Ok(link.welcome.clone())
            }
            other => Err(RpcError::method_not_found(other)),
        }
    }

    fn notification(&self, method: &str, params: Value) {
        let Some(link) = self.0.upgrade() else {
            return;
        };
        let label = params["label"].as_str().map(str::to_string);
        match (method, label) {
            ("log", _) => {
                let recycled = params["line"]
                    .as_str()
                    .and_then(recycled_window)
                    .map(str::to_string);
                (link.sink)("termpaper.log", params);
                if let Some(label) = recycled.filter(|_| link.is_current(self.1)) {
                    let peer = lock(&link.state).peer.clone();
                    let error =
                        RpcError::new(wire::code::PAGE_GONE, format!("{RELOADED}: window {label}"));
                    let failed = peer.map_or(0, |p| p.fail_pending(&error));
                    (link.sink)(
                        "termpaper.page.recycled",
                        json!({ "window": label, "requestsFailed": failed }),
                    );
                }
            }
            (other, _) if !link.is_current(self.1) => (link.sink)(
                "termpaper.previous.notification",
                json!({ "method": other, "params": params }),
            ),
            ("window.ready", Some(label)) => {
                let mut state = lock(&link.state);
                state.ready.retain(|l| *l != label);
                state.ready.push(label);
                drop(state);
                link.changed.notify_all();
                (link.sink)("termpaper.window.ready", params);
            }
            ("window.closed", Some(label)) => {
                lock(&link.state).ready.retain(|l| *l != label);
                link.changed.notify_all();
                (link.sink)("termpaper.window.closed", params);
            }
            (other, _) => (link.sink)(
                "termpaper.notification",
                json!({ "method": other, "params": params }),
            ),
        }
    }

    fn closed(&self, why: &str) {
        if let Some(link) = self.0.upgrade() {
            let kind = if link.is_current(self.1) {
                "termpaper.disconnected"
            } else {
                "termpaper.previous.disconnected"
            };
            (link.sink)(kind, json!({ "why": why }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Termpaper end: connects with `token`, says hello, and answers `app.info`.
    struct App;
    impl Handler for App {
        fn request(&self, method: &str, _: Value) -> Result<Value, RpcError> {
            match method {
                "app.info" => Ok(json!({ "pid": 7 })),
                other => Err(RpcError::method_not_found(other)),
            }
        }
    }

    fn link() -> (Arc<Link>, Arc<Mutex<Vec<String>>>) {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let into = heard.clone();
        let sink: Sink = Arc::new(move |kind, _| lock(&into).push(kind.to_string()));
        (
            Link::listen(sink, json!({ "check": "smoke" })).unwrap(),
            heard,
        )
    }

    fn until(test: impl Fn() -> bool) -> bool {
        (0..200).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            test()
        })
    }

    #[test]
    fn termpaper_connects_says_hello_and_is_asked() {
        let (link, heard) = link();
        assert!(wire::loopback_address(&link.url).is_some());
        let app = Peer::start(
            wire::connect(&link.url, &link.token).unwrap(),
            Arc::new(App),
        )
        .unwrap();
        assert!(until(|| link.connected()));
        let second = Duration::from_secs(5);
        assert_eq!(
            app.request("hello", json!({ "pid": 7 }), second),
            Ok(json!({ "check": "smoke" }))
        );
        assert_eq!(link.hello(), Some(json!({ "pid": 7 })));
        assert_eq!(
            link.request("app.info", json!({}), second),
            Ok(json!({ "pid": 7 }))
        );
        app.notify("window.ready", json!({ "label": "main" }));
        app.notify("window.ready", json!({ "label": "termpaper-9" }));
        assert!(link.wait_ready("main", second));
        assert!(link.wait_ready("termpaper-9", second));
        assert_eq!(link.newest_window().as_deref(), Some("termpaper-9"));
        app.notify("window.closed", json!({ "label": "termpaper-9" }));
        assert!(until(|| link.newest_window().is_none()));
        assert!(!link.wait_ready("termpaper-9", Duration::from_millis(50)));
        app.notify("log", json!({ "line": "x" }));
        app.close();
        assert!(until(
            || lock(&heard).contains(&"termpaper.disconnected".to_string())
        ));
        assert_eq!(
            lock(&heard)[..5],
            [
                "termpaper.connected",
                "termpaper.hello",
                "termpaper.window.ready",
                "termpaper.window.ready",
                "termpaper.window.closed"
            ]
        );
        assert!(lock(&heard).contains(&"termpaper.log".to_string()));
        assert_eq!(
            link.request("app.info", json!({}), second)
                .unwrap_err()
                .code,
            wire::code::CLOSED
        );
    }

    /// A Termpaper end whose page never answers `pane.waitFor` (it was recycled under it).
    struct Lost;
    impl Handler for Lost {
        fn request(&self, _: &str, _: Value) -> Result<Value, RpcError> {
            std::thread::sleep(Duration::from_secs(6));
            Ok(json!(null))
        }
    }

    #[test]
    fn a_request_lost_to_a_recycle_fails_at_once() {
        let line = "2026-11-28 10:00:00.000Z [7] info recycle: window main's page at 812 MB: its process ended, the page comes back from its saved session";
        assert_eq!(recycled_window(line), Some("main"));
        assert_eq!(
            recycled_window("recycle: window termpaper-3's page at 800 MB: its process ended"),
            Some("termpaper-3")
        );
        assert_eq!(
            recycled_window("recycle: window main deferred (focused)"),
            None
        );
        assert_eq!(
            recycled_window("recycle: off (TERMPAPER_RECYCLE_MB=0)"),
            None
        );
        let (link, heard) = link();
        let app = Peer::start(
            wire::connect(&link.url, &link.token).unwrap(),
            Arc::new(Lost),
        )
        .unwrap();
        assert!(until(|| link.connected()));
        let asking = link.clone();
        let started = Instant::now();
        let waiting = std::thread::spawn(move || {
            asking.request("pane.waitFor", json!({}), Duration::from_secs(250))
        });
        std::thread::sleep(Duration::from_millis(300));
        app.notify("log", json!({ "line": line }));
        let error = waiting.join().unwrap().unwrap_err();
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(error.code, wire::code::PAGE_GONE);
        assert_eq!(error.message, format!("{RELOADED}: window main"));
        assert!(until(
            || lock(&heard).contains(&"termpaper.page.recycled".to_string())
        ));
        app.close();
    }

    #[test]
    fn a_connection_without_the_token_never_becomes_termpaper() {
        let (link, heard) = link();
        assert!(wire::connect(&link.url, &wire::new_token().unwrap()).is_err());
        assert!(until(
            || lock(&heard).contains(&"termpaper.refused".to_string())
        ));
        assert!(!link.connected());
    }

    #[test]
    fn what_an_older_connection_tells_changes_nothing() {
        let (link, heard) = link();
        let old = FromTermpaper(Arc::downgrade(&link), link.begin());
        let new = FromTermpaper(Arc::downgrade(&link), link.begin());
        new.notification("window.ready", json!({ "label": "main" }));
        old.notification("window.closed", json!({ "label": "main" }));
        old.notification("window.ready", json!({ "label": "termpaper-3" }));
        assert_eq!(link.ready(), ["main"]);
        assert_eq!(
            old.request("hello", json!({ "pid": 1 })),
            Ok(json!({ "check": "smoke" }))
        );
        assert_eq!(link.hello(), None);
        old.closed("the test");
        let heard = lock(&heard).clone();
        assert!(
            !heard.contains(&"termpaper.disconnected".to_string()),
            "{heard:?}"
        );
        assert!(heard.contains(&"termpaper.previous.disconnected".to_string()));
    }

    #[test]
    fn a_restarted_termpaper_replaces_the_first() {
        let (link, _) = link();
        let first = Peer::start(
            wire::connect(&link.url, &link.token).unwrap(),
            Arc::new(App),
        )
        .unwrap();
        assert!(until(|| link.connected()));
        first.notify("window.ready", json!({ "label": "main" }));
        assert!(link.wait_ready("main", Duration::from_secs(5)));
        link.reset();
        assert!(link.ready().is_empty());
        assert!(until(|| !first.is_open()));
        let _second = Peer::start(
            wire::connect(&link.url, &link.token).unwrap(),
            Arc::new(App),
        )
        .unwrap();
        assert!(until(|| link.connected()));
        assert_eq!(
            link.request("app.info", json!({}), Duration::from_secs(5)),
            Ok(json!({ "pid": 7 }))
        );
    }
}
