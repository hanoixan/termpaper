//! A session's output stall watch. The session's pty reads, its waits for the window, its input
//! writes, its resizes and the window's acknowledgments are timed, and one watcher thread for all
//! sessions logs a line when a session has read no output and had no acknowledgment for
//! `STALL_AFTER` while some is owed: the window has output to acknowledge, the reader waits for it, or
//! input waits on the console. A deliberate hold is no stall: a session moving to another window is
//! not looked at, and a pane whose consent bar waits acknowledges nothing each second (output-flow.ts).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// No output read for this long, with output owed, is a stall.
pub const STALL_AFTER: Duration = Duration::from_secs(5);

/// An input write taking this long counts as waiting on the console.
const SLOW_WRITE: Duration = Duration::from_secs(1);

/// Milliseconds since the first probe, plus one: 0 is "never" or "not now".
fn now_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

/// One session's timings (clones share them).
#[derive(Clone, Default)]
pub struct Probe(Arc<Shared>);

#[derive(Default)]
struct Shared {
    /// When the session began to be watched: "never" counts from then.
    born: AtomicU64,
    /// When the last read gave output, and how much the reads gave.
    last_read: AtomicU64,
    reads: AtomicU64,
    read_bytes: AtomicU64,
    /// Since when the reader is in the pty's read, waits for the window, the input thread is in a
    /// write to the pty, or a resize is in the pseudo console: 0 while not.
    reading: AtomicU64,
    waiting: AtomicU64,
    writing: AtomicU64,
    resizing: AtomicU64,
    /// When the window last acknowledged output through the current channel.
    last_ack: AtomicU64,
}

/// Times one wait (`Probe::waiting`): the time is cleared when it goes.
pub struct Since<'a>(&'a AtomicU64);

impl<'a> Since<'a> {
    fn start(field: &'a AtomicU64) -> Self {
        field.store(now_ms(), Ordering::SeqCst);
        Self(field)
    }
}

impl Drop for Since<'_> {
    fn drop(&mut self) {
        self.0.store(0, Ordering::SeqCst);
    }
}

impl Probe {
    /// Runs `read` (the pty's read), timed and counted.
    pub fn read(&self, read: impl FnOnce() -> std::io::Result<usize>) -> std::io::Result<usize> {
        let since = Since::start(&self.0.reading);
        let result = read();
        drop(since);
        if let Ok(n @ 1..) = result {
            self.0.reads.fetch_add(1, Ordering::SeqCst);
            self.0.read_bytes.fetch_add(n as u64, Ordering::SeqCst);
            self.0.last_read.store(now_ms(), Ordering::SeqCst);
        }
        result
    }

    /// The reader waits for the window while the guard lives.
    pub fn waiting(&self) -> Since<'_> {
        Since::start(&self.0.waiting)
    }

    /// Runs `write` (an input write to the pty), timed.
    pub fn write<T>(&self, write: impl FnOnce() -> T) -> T {
        let _since = Since::start(&self.0.writing);
        write()
    }

    /// Runs `resize` (the pseudo console's), timed.
    pub fn resize<T>(&self, resize: impl FnOnce() -> T) -> T {
        let _since = Since::start(&self.0.resizing);
        resize()
    }

    /// The window acknowledged output through the current channel.
    pub fn acked(&self) {
        self.0.last_ack.store(now_ms(), Ordering::SeqCst);
    }

    /// How long ago `field` was set, in ms; None while it is 0.
    fn age(field: &AtomicU64, now: u64) -> Option<u64> {
        match field.load(Ordering::SeqCst) {
            0 => None,
            t => Some(now.saturating_sub(t)),
        }
    }

    /// How long ago `field` was set, or the session began to be watched if it never was.
    fn quiet_for(&self, field: &AtomicU64, now: u64) -> u64 {
        Self::age(field, now)
            .or_else(|| Self::age(&self.0.born, now))
            .unwrap_or(0)
    }

    /// No output read and no acknowledgment for `STALL_AFTER` while some is owed.
    fn stalled(&self, unacked: usize, now: u64) -> bool {
        let after = STALL_AFTER.as_millis() as u64;
        let quiet = self.quiet_for(&self.0.last_read, now) >= after
            && self.quiet_for(&self.0.last_ack, now) >= after;
        let writing =
            Self::age(&self.0.writing, now).is_some_and(|t| t >= SLOW_WRITE.as_millis() as u64);
        quiet && (unacked > 0 || writing || self.0.waiting.load(Ordering::SeqCst) != 0)
    }

    /// The state, for the log line.
    fn describe(&self, unacked: usize, messages: usize, now: u64) -> String {
        let s = &self.0;
        let ago = |f: &AtomicU64| match Self::age(f, now) {
            Some(ms) => format!("{ms} ms ago"),
            None => "never".to_string(),
        };
        let since = |f: &AtomicU64| match Self::age(f, now) {
            Some(ms) => format!("for {ms} ms"),
            None => "no".to_string(),
        };
        format!(
            "last read {} ({} reads, {} bytes); {unacked} bytes in {messages} messages unacknowledged, \
             last acknowledgment {}; waiting for the window {}, in the pty's read {}, writing input {}, resizing {}",
            ago(&s.last_read),
            s.reads.load(Ordering::SeqCst),
            s.read_bytes.load(Ordering::SeqCst),
            ago(&s.last_ack),
            since(&s.waiting),
            since(&s.reading),
            since(&s.writing),
            since(&s.resizing),
        )
    }
}

/// A session watched: its id, its owner (gone with the session), and whether its stall was logged.
struct Watched {
    id: String,
    owner: crate::session::WeakOwner,
    logged: bool,
}

static WATCHED: Mutex<Vec<Watched>> = Mutex::new(Vec::new());

/// Watches session `id` until it ends: a stall is logged once, as it starts. One thread, started with
/// the first session, looks at every session each second.
pub fn watch(id: String, owner: &crate::session::Owner) {
    owner
        .flow()
        .probe()
        .0
        .born
        .store(now_ms(), Ordering::SeqCst);
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        // Builder, not thread::spawn, which panics when no thread can be made.
        let started = std::thread::Builder::new()
            .name("stall-watch".into())
            .spawn(|| loop {
                std::thread::sleep(Duration::from_secs(1));
                look();
            });
        if let Err(e) = started {
            crate::applog::warn(&format!("stall watch not started: {e}"));
        }
    });
    let mut watched = WATCHED.lock().unwrap_or_else(crate::applog::recovered);
    watched.push(Watched {
        id,
        owner: owner.downgrade(),
        logged: false,
    });
}

/// One look at every session watched; the ones that ended are let go.
fn look() {
    let mut watched = WATCHED.lock().unwrap_or_else(crate::applog::recovered);
    watched.retain_mut(|w| {
        let Some(owner) = w.owner.upgrade() else {
            return false;
        };
        let flow = owner.flow();
        if flow.is_ended() {
            return false;
        }
        let ((unacked, messages, channel), now) = (flow.owed(), now_ms());
        // Output kept while the session moves to another window waits for that window on purpose.
        let stalled = !owner.holding() && flow.probe().stalled(unacked, now);
        if stalled && !w.logged {
            let state = flow.probe().describe(unacked, messages, now);
            crate::applog::warn(&format!(
                "output stalled: session {} (channel {channel}): {state}",
                w.id
            ));
        }
        w.logged = stalled;
        true
    });
}

/// A pty's input writer, its writes timed (`Probe::write`).
pub struct Timed<W> {
    writer: W,
    probe: Probe,
}

impl<W> Timed<W> {
    pub fn new(writer: W, probe: Probe) -> Self {
        Self { writer, probe }
    }
}

impl<W: std::io::Write> std::io::Write for Timed<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let writer = &mut self.writer;
        self.probe.write(|| writer.write(buf))
    }

    fn flush(&mut self) -> std::io::Result<()> {
        let writer = &mut self.writer;
        self.probe.write(|| writer.flush())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `Probe` times from `now_ms`: these move its fields back by hand.
    fn set(field: &AtomicU64, ms_ago: u64, now: u64) {
        field.store(now - ms_ago, Ordering::SeqCst);
    }

    #[test]
    fn a_stall_is_no_output_read_while_some_is_owed() {
        let p = Probe::default();
        let now = 100_000;
        set(&p.0.born, 60_000, now);
        set(&p.0.last_read, 6000, now);
        assert!(!p.stalled(0, now), "a quiet session owes nothing");
        assert!(p.stalled(10, now), "unacknowledged output");
        set(&p.0.waiting, 6000, now);
        assert!(p.stalled(0, now), "the reader waits for the window");
        p.0.waiting.store(0, Ordering::SeqCst);
        set(&p.0.writing, 2000, now);
        assert!(p.stalled(0, now), "input waits on the console");
        set(&p.0.last_read, 1000, now);
        assert!(!p.stalled(10, now), "output was read a second ago");
        set(&p.0.last_read, 6000, now);
        set(&p.0.last_ack, 1000, now);
        assert!(
            !p.stalled(10, now),
            "acknowledgments still come (a slow parse, a consent bar)"
        );
    }

    /// "Never" counts from when the session began to be watched, not from the first probe of the run.
    #[test]
    fn a_new_session_is_not_quiet_at_once() {
        let p = Probe::default();
        let now = 100_000;
        set(&p.0.born, 1000, now);
        set(&p.0.writing, 2000, now);
        assert!(!p.stalled(0, now));
        set(&p.0.born, 6000, now);
        assert!(p.stalled(0, now));
    }

    #[test]
    fn the_line_says_what_is_owed_and_what_waits() {
        let p = Probe::default();
        let now = 100_000;
        set(&p.0.last_read, 6000, now);
        set(&p.0.waiting, 5000, now);
        let line = p.describe(1_048_576, 256, now);
        assert!(line.contains("last read 6000 ms ago"), "{line}");
        assert!(
            line.contains("1048576 bytes in 256 messages unacknowledged"),
            "{line}"
        );
        assert!(line.contains("last acknowledgment never"), "{line}");
        assert!(
            line.contains("waiting for the window for 5000 ms"),
            "{line}"
        );
        assert!(line.contains("writing input no"), "{line}");
    }
}
