//! Output pacing. A session's pty is read only while the window keeps up:
//! output sent and not yet acknowledged (parsed by the pane's terminal) is
//! counted, and reading stops at `OUTPUT_HIGH_WATER` until the window has
//! acknowledged all but `OUTPUT_LOW_WATER`. A program writing faster than
//! its pane draws is slowed, and nothing is dropped.

use std::io::Read;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

/// Output sent to a window and not yet acknowledged at which the session
/// stops reading its pty.
pub const OUTPUT_HIGH_WATER: usize = 1 << 20;

/// Reading resumes once the window has acknowledged all but this much.
pub const OUTPUT_LOW_WATER: usize = 256 << 10;

/// The most one read of a session's pty takes, so the most output can pass
/// `OUTPUT_HIGH_WATER` by.
pub const READ_CHUNK: usize = 64 << 10;

/// One session's count of unacknowledged output (clones share it).
#[derive(Clone, Default)]
pub struct Flow(Arc<Shared>);

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    /// Signalled when the window acknowledges output, or the session ends.
    room: Condvar,
}

#[derive(Default)]
struct State {
    /// The channel output goes through: acknowledgements through an earlier
    /// one are ignored.
    epoch: u64,
    unacked: usize,
    /// The session is over: reading never waits again (its last output drains).
    ended: bool,
}

impl Flow {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(crate::applog::recovered)
    }

    /// `bytes` more were sent (or held for the window that takes the session).
    pub fn sent(&self, bytes: usize) {
        self.lock().unacked += bytes;
    }

    /// Output goes through channel `epoch` from now on: what was sent through
    /// an earlier one no longer counts, `held` bytes (still to be sent) do.
    pub fn restart(&self, epoch: u64, held: usize) {
        let mut state = self.lock();
        state.epoch = epoch;
        state.unacked = held;
        self.0.room.notify_all();
    }

    /// The window has parsed `bytes` more of the output sent through channel `epoch`.
    pub fn ack(&self, epoch: u64, bytes: usize) {
        let mut state = self.lock();
        if state.epoch != epoch {
            return;
        }
        state.unacked = state.unacked.saturating_sub(bytes);
        if state.unacked <= OUTPUT_LOW_WATER {
            self.0.room.notify_all();
        }
    }

    /// Before each read of the pty: once `OUTPUT_HIGH_WATER` is unacknowledged,
    /// waits until no more than `OUTPUT_LOW_WATER` is, or the session ends.
    pub fn wait_for_room(&self) {
        let mut state = self.lock();
        if state.unacked < OUTPUT_HIGH_WATER {
            return;
        }
        while state.unacked > OUTPUT_LOW_WATER && !state.ended {
            state = self
                .0
                .room
                .wait(state)
                .unwrap_or_else(crate::applog::recovered);
        }
    }

    /// Reading is paused (or about to be) until the window catches up: more output may be waiting.
    pub fn behind(&self) -> bool {
        let state = self.lock();
        state.unacked >= OUTPUT_HIGH_WATER && !state.ended
    }

    /// The session is over: reading goes on to the end, unpaced.
    pub fn end(&self) {
        self.lock().ended = true;
        self.0.room.notify_all();
    }

    /// Output not yet acknowledged.
    #[cfg(test)]
    pub fn unacked(&self) -> usize {
        self.lock().unacked
    }
}

/// A session's pty, read only while its window keeps up.
pub struct Paced {
    pub reader: Box<dyn Read + Send>,
    pub flow: Flow,
}

impl Read for Paced {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.flow.wait_for_room();
        self.reader.read(buf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// A pty with `left` bytes to give, as fast as asked.
    struct Fast {
        left: usize,
    }
    impl Read for Fast {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = buf.len().min(self.left);
            buf[..n].fill(b'x');
            self.left -= n;
            Ok(n)
        }
    }

    type Sent = Arc<Mutex<usize>>;

    /// Reads `total` bytes through `flow`'s pacing, as a session's reader
    /// does, each chunk counted as sent to the window.
    fn read_through(flow: &Flow, total: usize) -> (std::thread::JoinHandle<()>, Sent) {
        let sent: Sent = Arc::default();
        let (f, s) = (flow.clone(), sent.clone());
        let reader = crate::pty::read_loop(
            Box::new(Paced {
                reader: Box::new(Fast { left: total }),
                flow: flow.clone(),
            }),
            move |d| {
                f.sent(d.len());
                *s.lock().unwrap() += d.len();
            },
            || {},
        );
        (reader, sent)
    }

    /// What has been sent once it stops growing.
    fn settled(sent: &Sent) -> usize {
        let mut last = *sent.lock().unwrap();
        loop {
            std::thread::sleep(Duration::from_millis(100));
            let now = *sent.lock().unwrap();
            if now == last {
                return now;
            }
            last = now;
        }
    }

    #[test]
    fn reading_pauses_at_the_high_watermark_and_resumes_on_ack() {
        let flow = Flow::default();
        flow.restart(1, 0);
        let total = 8 * OUTPUT_HIGH_WATER;
        let (reader, sent) = read_through(&flow, total);
        let first = settled(&sent);
        assert!(
            (OUTPUT_HIGH_WATER..OUTPUT_HIGH_WATER + READ_CHUNK).contains(&first),
            "paused after {first}"
        );
        assert_eq!(flow.unacked(), first);

        // Acknowledged down to just above the low watermark: still paused.
        flow.ack(1, first - OUTPUT_LOW_WATER - 1);
        assert_eq!(settled(&sent), first);
        // An acknowledgement through an earlier channel counts for nothing.
        flow.ack(0, first);
        assert_eq!(settled(&sent), first);
        // Down to the low watermark: reading resumes, up to the high one again.
        flow.ack(1, 1);
        let resumed = settled(&sent) - first;
        assert!(
            (OUTPUT_HIGH_WATER - OUTPUT_LOW_WATER
                ..OUTPUT_HIGH_WATER - OUTPUT_LOW_WATER + READ_CHUNK)
                .contains(&resumed),
            "read {resumed} more"
        );

        // A window that keeps acknowledging takes all of it.
        let deadline = Instant::now() + Duration::from_secs(5);
        while *sent.lock().unwrap() < total {
            assert!(Instant::now() < deadline, "not all read");
            flow.ack(1, flow.unacked());
            std::thread::sleep(Duration::from_millis(5));
        }
        reader.join().unwrap();
    }

    #[test]
    fn a_session_that_ends_is_read_to_the_end_unpaced() {
        let flow = Flow::default();
        let total = 4 * OUTPUT_HIGH_WATER;
        let (reader, sent) = read_through(&flow, total);
        settled(&sent);
        flow.end();
        reader.join().unwrap();
        assert_eq!(*sent.lock().unwrap(), total);
    }
}
