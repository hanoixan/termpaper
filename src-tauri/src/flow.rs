//! Output pacing. A session's pty is read only while the window keeps up:
//! output sent and not yet acknowledged (parsed by the pane's terminal) is
//! counted, and reading stops at `OUTPUT_HIGH_WATER` until the window has
//! acknowledged all but `OUTPUT_LOW_WATER`. A program writing faster than
//! its pane draws is slowed, and nothing is dropped.
//!
//! The messages carrying it are counted too: with `MESSAGE_HIGH_WATER` of them
//! unacknowledged, output read is kept (`kept`) and goes as one message once
//! the window has acknowledged some (`Owner::send`, session.rs). On Windows
//! each message is a script posted to the main thread's message queue, which
//! holds 10,000 at most, for every window and for WebView2's own messages too.
//! ConPTY gives a line-buffered flood a line or so a read, so a megabyte in
//! flight was some 20,000 messages: a main thread busy for a second filled the
//! queue, a post failed, and the pane's output stopped for good. A failed post
//! of a channel message is now posted again (channel_post.rs); this bound keeps
//! the queue from filling in the first place, which no retry can undo for the
//! posts that are not Termpaper's.

use std::collections::VecDeque;
use std::io::Read;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

/// The watermarks and the read size, which the frontend shares (contract.json): output sent and not
/// acknowledged at which reading stops (`OUTPUT_HIGH_WATER`, 1 MiB), what it must fall to before
/// reading resumes (`OUTPUT_LOW_WATER`, 256 KiB), and the most one read takes (`READ_CHUNK`, 64 KiB).
pub use crate::contract::{OUTPUT_HIGH_WATER, OUTPUT_LOW_WATER, READ_CHUNK};

/// Output messages sent and not acknowledged past which output is kept and sent as one message. A
/// session posts about this many at most to the main thread's queue (10,000), its exit and other messages
/// aside: some 39 sessions flooding through a main thread that stopped fill it (their own messages are
/// then posted again, see channel_post.rs).
pub const MESSAGE_HIGH_WATER: usize = 256;

/// One session's count of unacknowledged output (clones share it).
#[derive(Clone, Default)]
pub struct Flow(Arc<Shared>);

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    probe: crate::stall::Probe,
    /// Signalled when the window acknowledges output, or the session ends.
    room: Condvar,
}

#[derive(Default)]
struct State {
    /// The channel output goes through: acknowledgements through an earlier
    /// one are ignored.
    epoch: u64,
    unacked: usize,
    /// Where each unacknowledged message ends, in bytes sent through the channel (`sent`), oldest first.
    ends: VecDeque<u64>,
    /// Bytes sent and acknowledged through the channel.
    sent: u64,
    acked: u64,
    /// The session is over: reading never waits again (its last output drains).
    ended: bool,
}

impl Flow {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(crate::applog::recovered)
    }

    /// A message of `bytes` more was sent (or held for the window that takes the session).
    pub fn sent(&self, bytes: usize) {
        let mut state = self.lock();
        state.unacked += bytes;
        state.send(bytes);
    }

    /// `bytes` more were read and kept, to go in a later message (`released`).
    pub fn kept(&self, bytes: usize) {
        self.lock().unacked += bytes;
    }

    /// The `bytes` kept went as one message.
    pub fn released(&self, bytes: usize) {
        self.lock().send(bytes);
    }

    /// Fewer than `MESSAGE_HIGH_WATER` messages are unacknowledged: output may go as it is read.
    pub fn message_room(&self) -> bool {
        self.lock().ends.len() < MESSAGE_HIGH_WATER
    }

    /// Output goes through channel `epoch` from now on: what was sent through
    /// an earlier one no longer counts, the `held` messages (their sizes, still to be sent) do.
    pub fn restart(&self, epoch: u64, held: impl IntoIterator<Item = usize>) {
        let mut state = self.lock();
        state.epoch = epoch;
        state.unacked = 0;
        state.ends.clear();
        state.sent = 0;
        state.acked = 0;
        for bytes in held {
            state.unacked += bytes;
            state.send(bytes);
        }
        self.0.room.notify_all();
    }

    /// The window has parsed `bytes` more of the output sent through channel `epoch`.
    pub fn ack(&self, epoch: u64, bytes: usize) {
        let mut state = self.lock();
        if state.epoch != epoch {
            return;
        }
        self.0.probe.acked();
        state.unacked = state.unacked.saturating_sub(bytes);
        state.acked += bytes as u64;
        while state.ends.front().is_some_and(|&end| end <= state.acked) {
            state.ends.pop_front();
        }
        if state.caught_up() {
            self.0.room.notify_all();
        }
    }

    /// Before each read of the pty: once `OUTPUT_HIGH_WATER` is unacknowledged (kept output too),
    /// waits until no more than `OUTPUT_LOW_WATER` is, or the session ends.
    pub fn wait_for_room(&self) {
        let mut state = self.lock();
        if !state.full() {
            return;
        }
        let _waiting = self.0.probe.waiting();
        while !state.caught_up() && !state.ended {
            state = self
                .0
                .room
                .wait(state)
                .unwrap_or_else(crate::applog::recovered);
        }
    }

    /// The session's timings (see `stall`).
    pub fn probe(&self) -> &crate::stall::Probe {
        &self.0.probe
    }

    /// The bytes and the messages not yet acknowledged, and the channel, for the stall watch.
    pub fn owed(&self) -> (usize, usize, u64) {
        let state = self.lock();
        (state.unacked, state.ends.len(), state.epoch)
    }

    /// The session is over.
    pub fn is_ended(&self) -> bool {
        self.lock().ended
    }

    /// Reading is paused (or about to be) until the window catches up: more output may be waiting.
    pub fn behind(&self) -> bool {
        let state = self.lock();
        state.full() && !state.ended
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

impl State {
    /// A message of `bytes` (already counted as unacknowledged) went through the channel.
    fn send(&mut self, bytes: usize) {
        self.sent += bytes as u64;
        self.ends.push_back(self.sent);
    }

    /// Reading stops.
    fn full(&self) -> bool {
        self.unacked >= OUTPUT_HIGH_WATER
    }

    /// Reading resumes.
    fn caught_up(&self) -> bool {
        self.unacked <= OUTPUT_LOW_WATER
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
        let reader = &mut self.reader;
        self.flow.probe().read(|| reader.read(buf))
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
        flow.restart(1, std::iter::empty());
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

    /// A message counts as acknowledged once all its bytes are: `MESSAGE_HIGH_WATER` of them leave no
    /// room for more until the window has acknowledged one whole.
    #[test]
    fn message_room_follows_whole_messages_acknowledged() {
        let flow = Flow::default();
        flow.restart(1, std::iter::empty());
        for _ in 0..MESSAGE_HIGH_WATER {
            flow.sent(80);
        }
        assert!(!flow.message_room());
        flow.kept(500);
        flow.ack(1, 79);
        assert!(!flow.message_room(), "part of a message acknowledged");
        flow.ack(0, 80);
        assert!(
            !flow.message_room(),
            "acknowledged through an earlier channel"
        );
        flow.ack(1, 1);
        assert!(flow.message_room());
        // The kept bytes count as unacknowledged before and after they go.
        flow.released(500);
        assert_eq!(flow.unacked(), (MESSAGE_HIGH_WATER - 1) * 80 + 500);
        assert!(!flow.message_room());
    }

    /// Held output (a session moving to another window) is sent as the messages it was kept in.
    #[test]
    fn held_messages_count_on_the_new_channel() {
        let flow = Flow::default();
        flow.restart(2, std::iter::repeat_n(10, MESSAGE_HIGH_WATER));
        assert!(!flow.message_room());
        assert_eq!(flow.unacked(), 10 * MESSAGE_HIGH_WATER);
        flow.ack(2, 10);
        assert!(flow.message_room());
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
