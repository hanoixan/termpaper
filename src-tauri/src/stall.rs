//! A session's output stall watch. The session's pty reads, its waits for the window, its input
//! writes, its resizes and the window's acknowledgements are timed, and a thread of the session's
//! logs one line when no output has been read for `STALL_AFTER` while some is owed: the window has
//! output to acknowledge, the reader waits for it, or input waits on the console.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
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

    /// No output read for `STALL_AFTER` (since the probe began, if none ever was) while some is owed.
    fn stalled(&self, unacked: usize, now: u64) -> bool {
        let quiet =
            Self::age(&self.0.last_read, now).unwrap_or(now) >= STALL_AFTER.as_millis() as u64;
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
             last acknowledgement {}; waiting for the window {}, in the pty's read {}, writing input {}, resizing {}",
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

/// Watches session `id`'s `flow` every second until the session ends: a stall is logged once, as it starts.
pub fn watch(id: String, flow: crate::flow::Flow) {
    std::thread::spawn(move || {
        let mut logged = false;
        while !flow.is_ended() {
            std::thread::sleep(Duration::from_secs(1));
            let ((unacked, messages), now) = (flow.owed(), now_ms());
            let stalled = flow.probe().stalled(unacked, now);
            if stalled && !logged {
                let state = flow.probe().describe(unacked, messages, now);
                crate::applog::log(&format!("output stalled: session {id}: {state}"));
            }
            logged = stalled;
        }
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
        assert!(line.contains("last acknowledgement never"), "{line}");
        assert!(
            line.contains("waiting for the window for 5000 ms"),
            "{line}"
        );
        assert!(line.contains("writing input no"), "{line}");
    }
}
