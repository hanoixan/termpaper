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
    /// Signaled when the window acknowledges output, or the session ends.
    room: Condvar,
}

#[derive(Default)]
struct State {
    /// The channel output goes through: acknowledgments through an earlier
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
    /// Reading stops for good (`cut`): the session goes to another process (restart.rs).
    cut: bool,
    /// The reader has stopped (its `Paced` dropped).
    reader_gone: bool,
    /// The reading thread, for `cut` to break a read under way.
    reader: Option<ReaderThread>,
}

/// The thread a session's pty is read on, for `Flow::cut` to break a read under way: its handle
/// (Windows: `CancelSynchronousIo`), or its pthread (POSIX: a signal whose handler does nothing,
/// installed without SA_RESTART, so the read returns EINTR).
struct ReaderThread(#[cfg(windows)] isize, #[cfg(unix)] libc::pthread_t);

// SAFETY: a thread handle (Windows) or pthread_t (POSIX) is a plain identifier, usable from any
// thread; `Paced` drops it on the reading thread before that thread ends (see `Drop for Paced`).
unsafe impl Send for ReaderThread {}

impl ReaderThread {
    fn current() -> ReaderThread {
        #[cfg(windows)]
        {
            extern "system" {
                fn GetCurrentThread() -> isize;
                fn GetCurrentProcess() -> isize;
                fn DuplicateHandle(
                    sp: isize,
                    h: isize,
                    tp: isize,
                    out: *mut isize,
                    access: u32,
                    inherit: i32,
                    options: u32,
                ) -> i32;
            }
            const DUPLICATE_SAME_ACCESS: u32 = 2;
            let mut handle = 0isize;
            // SAFETY: the pseudo-handles are always valid in this process, and `handle` is a live
            // out-pointer. On failure `handle` stays 0, and the cut just cannot break a read.
            let ok = unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    GetCurrentThread(),
                    GetCurrentProcess(),
                    &mut handle,
                    0,
                    0,
                    DUPLICATE_SAME_ACCESS,
                )
            };
            if ok == 0 {
                crate::applog::warn("a session's reading thread could not be duplicated: a cut waits for its read to end");
                handle = 0;
            }
            ReaderThread(handle)
        }
        #[cfg(unix)]
        {
            // SAFETY: pthread_self has no preconditions.
            ReaderThread(unsafe { libc::pthread_self() })
        }
    }

    /// Breaks a read under way on the thread (none: nothing happens).
    fn interrupt(&self) {
        #[cfg(windows)]
        {
            extern "system" {
                fn CancelSynchronousIo(thread: isize) -> i32;
            }
            // SAFETY: self.0 is this struct's own duplicated handle (or 0, which fails harmlessly).
            // A failure means no read was under way, which is what was wanted.
            unsafe {
                CancelSynchronousIo(self.0);
            }
        }
        #[cfg(unix)]
        {
            interrupt_signal();
            // SAFETY: the thread is alive: `Paced` drops this struct on that thread before it ends.
            // SIGURG's handler (interrupt_signal) does nothing.
            unsafe {
                libc::pthread_kill(self.0, libc::SIGURG);
            }
        }
    }
}

#[cfg(windows)]
impl Drop for ReaderThread {
    fn drop(&mut self) {
        extern "system" {
            fn CloseHandle(h: isize) -> i32;
        }
        if self.0 == 0 {
            return;
        }
        // SAFETY: self.0 is the handle DuplicateHandle gave this struct, closed once here.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

/// SIGURG (ignored by default) given a handler that does nothing, without SA_RESTART: sent to a
/// reading thread, its read returns EINTR. Installed once.
#[cfg(unix)]
fn interrupt_signal() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    extern "C" fn nothing(_: libc::c_int) {}
    // SAFETY: a zeroed sigaction is a valid starting value, and `nothing` is async-signal-safe.
    ONCE.call_once(|| unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = nothing as usize;
        action.sa_flags = 0;
        libc::sigemptyset(&mut action.sa_mask);
        libc::sigaction(libc::SIGURG, &action, std::ptr::null_mut());
    });
}

/// Why a read failed: the session was cut (`Flow::cut`).
pub fn cut_error() -> std::io::Error {
    std::io::Error::other("cut: the session goes to another process")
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
        while !state.caught_up() && !state.ended && !state.cut {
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

    /// Reading stops for good, at a read's end: the session goes to another process (restart.rs).
    /// A read under way is broken off (its bytes stay in the pty for the next reader); one that has
    /// returned is the session's last. Waits up to `within` for the reader to stop: true if it has (or
    /// never started).
    pub fn cut(&self, within: std::time::Duration) -> bool {
        let deadline = std::time::Instant::now() + within;
        let mut state = self.lock();
        state.cut = true;
        self.0.room.notify_all();
        loop {
            if state.reader_gone || state.reader.is_none() {
                return true;
            }
            if let Some(reader) = &state.reader {
                reader.interrupt();
            }
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            if left.is_zero() {
                return false;
            }
            state = self
                .0
                .room
                .wait_timeout(state, left.min(std::time::Duration::from_millis(20)))
                .unwrap_or_else(crate::applog::recovered)
                .0;
        }
    }

    fn is_cut(&self) -> bool {
        self.lock().cut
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
        {
            let mut state = self.flow.lock();
            if state.reader.is_none() {
                state.reader = Some(ReaderThread::current());
            }
        }
        self.flow.wait_for_room();
        if self.flow.is_cut() {
            return Err(cut_error());
        }
        let reader = &mut self.reader;
        match self.flow.probe().read(|| reader.read(buf)) {
            // Broken off by the cut: nothing was taken.
            Err(_) if self.flow.is_cut() => Err(cut_error()),
            read => read,
        }
    }
}

impl Drop for Paced {
    fn drop(&mut self) {
        let mut state = self.flow.lock();
        state.reader_gone = true;
        state.reader = None;
        self.flow.0.room.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// A cut stops reading at once, even a read under way: what the session's pty gets after it stays
    /// there, unread, for the process the session goes to (restart.rs).
    #[test]
    fn a_cut_breaks_a_read_under_way_and_leaves_the_rest_unread() {
        use std::io::Write;
        let (reader, mut writer) = std::io::pipe().unwrap();
        let mut spare = reader.try_clone().unwrap();
        let flow = Flow::default();
        let got = Arc::new(Mutex::new(Vec::<u8>::new()));
        let g = got.clone();
        let thread = crate::pty::read_loop(
            Box::new(Paced {
                reader: Box::new(reader),
                flow: flow.clone(),
            }),
            move |d: &[u8]| g.lock().unwrap().extend_from_slice(d),
            || {},
        );
        writer.write_all(b"before").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while got.lock().unwrap().len() < 6 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        // The reader is now blocked in a read with nothing to read.
        std::thread::sleep(Duration::from_millis(50));
        assert!(flow.cut(Duration::from_secs(5)), "the reader did not stop");
        thread.join().unwrap();
        writer.write_all(b"after").unwrap();
        let mut rest = [0u8; 5];
        spare.read_exact(&mut rest).unwrap();
        assert_eq!(&rest, b"after");
        assert_eq!(*got.lock().unwrap(), b"before");
    }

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
        // An acknowledgment through an earlier channel counts for nothing.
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
