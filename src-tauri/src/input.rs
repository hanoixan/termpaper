//! A session's input. What the window sends is queued and written to the
//! child on a thread of the session's own, so a child that reads its input
//! slowly (or not at all) holds up nothing but its own queue: the command
//! returns at once, other sessions go on, and the window can show how far a
//! big paste has got and drop the rest of it (`cancel`).

use std::collections::VecDeque;
use std::io::Write;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

/// The most input a session keeps queued; a write that would go past it fails.
pub const INPUT_QUEUE_LIMIT: usize = 64 << 20;

/// Input is queued, and written, in pieces this big at most: `cancel` drops
/// all of it but the piece being written.
const PIECE: usize = 16 << 10;

/// Why input was not queued. Its text is what the window shows.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum InputError {
    /// An earlier write to the child failed (as the writer said): nothing more reaches it.
    #[error("{0}")]
    Failed(String),
    #[error("the session has ended")]
    Ended,
    /// Queued already, in bytes.
    #[error("input queue full ({0} bytes waiting)")]
    Full(usize),
}

/// How far a session's input has got, in bytes since the session started.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Progress {
    /// Accepted from the window.
    pub accepted: u64,
    /// Written to the child, or dropped (cancelled, or the child is gone).
    pub done: u64,
}

#[derive(Default)]
struct State {
    queue: VecDeque<Vec<u8>>,
    /// Bytes in `queue`.
    queued: usize,
    progress: Progress,
    /// Set when the session ends: the thread stops, dropping what is left.
    closed: bool,
    /// Why writing failed; later writes fail with it.
    failed: Option<InputError>,
    /// The thread has ended (its writer dropped).
    stopped: bool,
}

struct Shared {
    state: Mutex<State>,
    /// Signalled when input is queued, or the session ends.
    wake: Condvar,
}

fn lock(shared: &Shared) -> MutexGuard<'_, State> {
    shared.state.lock().unwrap_or_else(crate::applog::recovered)
}

/// The input of one session (clones share it).
#[derive(Clone)]
pub struct Input(Arc<Shared>);

impl Input {
    /// Writes to `writer` from a thread of its own until `close`.
    pub fn start(mut writer: Box<dyn Write + Send>) -> Self {
        let input = Self(Arc::new(Shared {
            state: Mutex::new(State::default()),
            wake: Condvar::new(),
        }));
        let shared = input.0.clone();
        std::thread::spawn(move || {
            write_queued(&shared, writer.as_mut());
            drop(writer);
            lock(&shared).stopped = true;
        });
        input
    }

    /// The thread has ended: what it wrote to is closed.
    #[cfg(test)]
    pub fn stopped(&self) -> bool {
        lock(&self.0).stopped
    }

    /// Queues `data` to be written after what is queued already; how far
    /// the input has got, this accepted (the window holds back more while
    /// much is waiting).
    pub fn write(&self, data: &[u8]) -> Result<Progress, InputError> {
        let mut state = lock(&self.0);
        if let Some(e) = &state.failed {
            return Err(e.clone());
        }
        if state.closed {
            return Err(InputError::Ended);
        }
        if state.queued + data.len() > INPUT_QUEUE_LIMIT {
            return Err(InputError::Full(state.queued));
        }
        for piece in pieces(data) {
            state.queue.push_back(piece.to_vec());
        }
        state.queued += data.len();
        state.progress.accepted += data.len() as u64;
        self.0.wake.notify_all();
        Ok(state.progress)
    }

    pub fn progress(&self) -> Progress {
        lock(&self.0).progress
    }

    /// Drops the input not yet written (the piece being written still goes);
    /// how many bytes were dropped.
    pub fn cancel(&self) -> u64 {
        drop_queue(&mut lock(&self.0))
    }

    /// The session ended: the thread stops (after the piece it is writing),
    /// and what is queued is dropped.
    pub fn close(&self) {
        let mut state = lock(&self.0);
        state.closed = true;
        drop_queue(&mut state);
        self.0.wake.notify_all();
    }
}

/// How far back from a cut an escape sequence is looked for.
const ESCAPE_LOOKBACK: usize = 64;

/// `data` in pieces of at most PIECE bytes, cut where they split no UTF-8
/// character and no escape sequence (one started in the last
/// ESCAPE_LOOKBACK bytes and not ended): a cancel drops whole pieces, and
/// the shell must not see half of either. src/input-progress.ts cuts the
/// same way.
fn pieces(data: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut rest = data;
    while rest.len() > PIECE {
        let cut = safe_cut(rest, PIECE);
        out.push(&rest[..cut]);
        rest = &rest[cut..];
    }
    if !rest.is_empty() {
        out.push(rest);
    }
    out
}

/// A cut of `data` at most `max`, moved back off a UTF-8 continuation byte
/// and before an escape sequence not ended by then. Never 0.
fn safe_cut(data: &[u8], max: usize) -> usize {
    let mut cut = max.min(data.len());
    while cut > 1 && cut < data.len() && data[cut] & 0xc0 == 0x80 {
        cut -= 1;
    }
    let from = cut.saturating_sub(ESCAPE_LOOKBACK);
    if let Some(e) = data[from..cut]
        .iter()
        .rposition(|&b| b == 0x1b)
        .map(|e| from + e)
    {
        if e > 0 && !escape_ended(&data[e..cut]) {
            cut = e;
        }
    }
    cut
}

/// Whether `seq` (starting with ESC) holds a whole escape sequence: CSI to
/// its final byte, OSC, DCS, APC and PM to BEL or ST, any other two bytes.
fn escape_ended(seq: &[u8]) -> bool {
    if seq.len() < 2 {
        return false;
    }
    match seq[1] {
        b'[' => seq[2..].iter().any(|&b| !(0x20..=0x3f).contains(&b)),
        b']' | b'P' | b'_' | b'^' => seq[2..]
            .iter()
            .enumerate()
            .any(|(i, &b)| b == 0x07 || (b == 0x1b && seq.get(i + 3) == Some(&b'\\'))),
        _ => true,
    }
}

/// The input thread: writes what is queued, in order, until the session
/// closes or the child is gone.
fn write_queued(shared: &Shared, writer: &mut (dyn Write + Send)) {
    loop {
        let piece = {
            let mut state = lock(shared);
            while state.queue.is_empty() && !state.closed {
                state = shared
                    .wake
                    .wait(state)
                    .unwrap_or_else(crate::applog::recovered);
            }
            if state.closed {
                return;
            }
            let piece = state.queue.pop_front().unwrap_or_default();
            state.queued -= piece.len();
            piece
        };
        let result = writer.write_all(&piece).and_then(|_| writer.flush());
        let mut state = lock(shared);
        state.progress.done += piece.len() as u64;
        if let Err(e) = result {
            // The child (or its console) is gone: nothing more reaches it.
            state.failed = Some(InputError::Failed(e.to_string()));
            drop_queue(&mut state);
            return;
        }
    }
}

fn drop_queue(state: &mut State) -> u64 {
    let dropped = state.queued as u64;
    state.queue.clear();
    state.queued = 0;
    state.progress.done += dropped;
    dropped
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    /// A child that reads its input only when the test lets it: each
    /// `write` call blocks until a permit arrives, then takes what it was given.
    struct Gated {
        permits: mpsc::Receiver<()>,
        got: Arc<Mutex<Vec<u8>>>,
    }
    impl Write for Gated {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.permits
                .recv()
                .map_err(|_| std::io::Error::from(std::io::ErrorKind::BrokenPipe))?;
            self.got.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn gated() -> (Input, mpsc::Sender<()>, Arc<Mutex<Vec<u8>>>) {
        let (permit, permits) = mpsc::channel();
        let got = Arc::new(Mutex::new(Vec::new()));
        (
            Input::start(Box::new(Gated {
                permits,
                got: got.clone(),
            })),
            permit,
            got,
        )
    }

    fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !done() {
            assert!(Instant::now() < deadline, "{what} not within 2 s");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn a_write_returns_at_once_though_the_child_reads_nothing() {
        let (input, _permit, _) = gated();
        let t = Instant::now();
        assert_eq!(
            input.write(&vec![b'x'; 8 << 20]).map(|p| p.accepted),
            Ok(8 << 20)
        );
        assert!(
            t.elapsed() < Duration::from_millis(500),
            "{:?}",
            t.elapsed()
        );
        assert_eq!(
            input.progress(),
            Progress {
                accepted: 8 << 20,
                done: 0
            }
        );
    }

    /// A cancel drops whole pieces, so a cut between pieces must split no
    /// character and no escape sequence (the shell would see half of one).
    #[test]
    fn pieces_split_no_character_and_no_escape_sequence() {
        let unit = "a\u{e9}\u{20ac}\u{1f600}\x1b[201~\x1b]0;title\x07".as_bytes();
        for shift in 0..unit.len() {
            let data: Vec<u8> = b"x"
                .repeat(shift)
                .into_iter()
                .chain(
                    unit.iter()
                        .copied()
                        .cycle()
                        .take(PIECE * 3 / unit.len() * unit.len()),
                )
                .collect();
            let pieces = pieces(&data);
            assert_eq!(pieces.concat(), data);
            // The last piece ends where the data does; the cuts are before it.
            for p in &pieces[..pieces.len() - 1] {
                assert!(p.len() <= PIECE);
                assert!(
                    std::str::from_utf8(p).is_ok(),
                    "a piece splits a character (shift {shift})"
                );
                let tail = &p[p.len().saturating_sub(64)..];
                if let Some(e) = tail.iter().rposition(|&b| b == 0x1b) {
                    let rest = &tail[e..];
                    let ended = rest.len() >= 2
                        && match rest[1] {
                            b'[' => rest[2..].iter().any(|&b| (0x40..=0x7e).contains(&b)),
                            b']' => rest.contains(&0x07),
                            _ => true,
                        };
                    assert!(
                        ended,
                        "a piece ends inside an escape sequence (shift {shift}): {:?}",
                        String::from_utf8_lossy(rest)
                    );
                }
            }
        }
    }

    #[test]
    fn input_reaches_the_child_in_order_and_progress_counts_it() {
        let (input, permit, got) = gated();
        let paste: Vec<u8> = (0..PIECE * 3 + 5).map(|i| (i % 251) as u8).collect();
        input.write(&paste).unwrap();
        assert_eq!(
            input.write(b"typed").unwrap().accepted,
            paste.len() as u64 + 5
        );
        for _ in 0..4 {
            permit.send(()).unwrap();
        }
        until("the paste written", || {
            input.progress().done == paste.len() as u64
        });
        permit.send(()).unwrap();
        until("all written", || {
            input.progress().done == paste.len() as u64 + 5
        });
        assert_eq!(*got.lock().unwrap(), [&paste[..], b"typed"].concat());
    }

    #[test]
    fn cancel_drops_what_is_not_yet_written_and_input_goes_on_after_it() {
        let (input, permit, got) = gated();
        input.write(&vec![b'p'; PIECE * 10]).unwrap();
        permit.send(()).unwrap();
        until("one piece written", || {
            input.progress().done == PIECE as u64
        });
        // The thread may already hold the next piece: it goes; the rest does not.
        let dropped = input.cancel();
        assert!(dropped >= (PIECE * 8) as u64, "dropped {dropped}");
        let p = input.progress();
        assert_eq!(p.accepted, (PIECE * 10) as u64);
        input.write(b"after").unwrap();
        for _ in 0..3 {
            let _ = permit.send(());
        }
        until("the rest written", || {
            input.progress().done == input.progress().accepted
        });
        let got = got.lock().unwrap();
        assert!(got.ends_with(b"after"));
        assert_eq!(got.len() as u64, (PIECE * 10) as u64 - dropped + 5);
    }

    #[test]
    fn the_queue_is_bounded() {
        let (input, _permit, _) = gated();
        input.write(&vec![0; INPUT_QUEUE_LIMIT]).unwrap();
        // The thread may have taken one piece off the queue to write.
        assert!(input.write(&vec![0; PIECE + 1]).is_err());
        input.cancel();
        assert!(input.write(b"more").is_ok());
    }

    #[test]
    fn closing_stops_the_thread_and_later_writes_fail() {
        let (input, permit, _) = gated();
        input.write(&vec![0; PIECE * 4]).unwrap();
        input.close();
        drop(permit);
        until("everything done", || {
            input.progress().done == input.progress().accepted
        });
        assert!(input.write(b"x").is_err());
    }

    #[test]
    fn a_child_that_is_gone_fails_later_writes() {
        let (input, permit, _) = gated();
        drop(permit);
        input.write(b"x").unwrap();
        until("the failed write seen", || input.write(b"y").is_err());
        assert_eq!(input.progress().done, input.progress().accepted);
    }
}
