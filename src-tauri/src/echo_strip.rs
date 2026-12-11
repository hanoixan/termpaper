//! Removes echoes of the input-direction messages Termpaper wrote (RFC
//! 2.6, "Echo of input messages": the ConPTY echo).
//!
//! What the window writes to a session goes through an [`EchoRecorder`],
//! which notes every whole `SOH 1533; … BEL` frame in it, just before the
//! frame is written, in the session's [`EchoLog`]. An echo of one shows on
//! the session's output either raw (`SOH 1533; … BEL`) or in caret notation
//! (`^A1533;…^G`). [`EchoStripper`] removes from the output an exact copy,
//! in either form, of a frame in the log, and nothing else:
//! - only frames written in the last [`ECHO_WINDOW`], at most
//!   [`MAX_RECENT`] of them (and [`MAX_RECENT_BYTES`] in all); each is
//!   removed once, then forgotten;
//! - while none is outstanding, output passes through untouched: a `^` or
//!   SOH is never held;
//! - bytes are held only while they are the start of an outstanding frame,
//!   so never more than one frame ([`MAX_FRAME`]); held bytes that stop
//!   matching are shown, and so are held bytes whose frames expire.

use std::collections::VecDeque;
use std::io::Write;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

const SOH: u8 = 0x01;
const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CARET: u8 = b'^';

const HEADER: &[u8] = b"\x011533;";

/// The longest input frame (RFC 3.5), header and terminator included.
/// Longer writes are not recorded, so their echo is shown.
pub const MAX_FRAME: usize = 65536;

/// How long after it is written a frame's echo is looked for. An echo comes
/// when a reader in line mode reads the frame: at once at a prompt, or when
/// a program that had not read it exits and the shell reads its type-ahead.
pub const ECHO_WINDOW: Duration = Duration::from_secs(10);

/// The most output held while it may be an echo: one frame, with room for
/// the cursor moves ConPTY draws inside it.
pub const MAX_HELD: usize = 2 * MAX_FRAME;

/// The longest control sequence taken inside an echo.
const MAX_CSI: usize = 32;

/// How long output must be quiet before bytes held as the start of an echo are shown anyway.
pub const IDLE_FLUSH: Duration = Duration::from_millis(50);

/// The most frames a session remembers, and their bytes in all.
pub const MAX_RECENT: usize = 32;
pub const MAX_RECENT_BYTES: usize = 256 << 10;

/// Which of a frame's two echo forms.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Form {
    Raw,
    Caret,
}

struct Recent {
    id: u64,
    raw: Vec<u8>,
    caret: Vec<u8>,
    at: Instant,
}

impl Recent {
    fn form(&self, form: Form) -> &[u8] {
        match form {
            Form::Raw => &self.raw,
            Form::Caret => &self.caret,
        }
    }
}

/// The frames recently written to one session, and the frame being written.
#[derive(Default)]
pub struct EchoLog {
    recent: VecDeque<Recent>,
    bytes: usize,
    next_id: u64,
    /// The written frame so far (from its SOH), while one is being written.
    writing: Option<Vec<u8>>,
}

pub type SharedEchoLog = Arc<Mutex<EchoLog>>;

fn lock(log: &SharedEchoLog) -> MutexGuard<'_, EchoLog> {
    log.lock().unwrap_or_else(crate::applog::recovered)
}

impl EchoLog {
    pub fn shared() -> SharedEchoLog {
        Arc::new(Mutex::new(EchoLog::default()))
    }

    /// Notes the whole frames in `data`, written to the session at `now`; a
    /// frame may span writes.
    pub fn record_at(&mut self, data: &[u8], now: Instant) {
        for &b in data {
            match self.writing.as_mut() {
                None => {
                    if b == SOH {
                        self.writing = Some(vec![SOH]);
                    }
                }
                Some(frame) => {
                    frame.push(b);
                    let n = frame.len();
                    let ok = if n <= HEADER.len() {
                        b == HEADER[n - 1]
                    } else {
                        b == BEL || (0x20..=0x7e).contains(&b)
                    };
                    if !ok || n > MAX_FRAME {
                        // Not a frame (or too long to be one): forget it; a SOH may start the next.
                        self.writing = if b == SOH { Some(vec![SOH]) } else { None };
                    } else if b == BEL && n > HEADER.len() {
                        let raw = self.writing.take().unwrap_or_default();
                        self.remember(raw, now);
                    }
                }
            }
        }
    }

    fn remember(&mut self, raw: Vec<u8>, now: Instant) {
        let mut caret = Vec::with_capacity(raw.len() + 2);
        caret.extend_from_slice(b"^A");
        caret.extend_from_slice(&raw[1..raw.len() - 1]);
        caret.extend_from_slice(b"^G");
        self.bytes += raw.len();
        self.recent.push_back(Recent {
            id: self.next_id,
            raw,
            caret,
            at: now,
        });
        self.next_id += 1;
        while self.recent.len() > MAX_RECENT || self.bytes > MAX_RECENT_BYTES {
            self.pop_front();
        }
    }

    fn pop_front(&mut self) {
        if let Some(r) = self.recent.pop_front() {
            self.bytes -= r.raw.len();
        }
    }

    /// Forgets frames written more than ECHO_WINDOW before `now`.
    fn expire(&mut self, now: Instant) {
        while self
            .recent
            .front()
            .is_some_and(|r| now.saturating_duration_since(r.at) > ECHO_WINDOW)
        {
            self.pop_front();
        }
    }

    fn get(&self, id: u64) -> Option<&Recent> {
        self.recent.iter().find(|r| r.id == id)
    }

    fn remove(&mut self, id: u64) {
        if let Some(i) = self.recent.iter().position(|r| r.id == id) {
            if let Some(r) = self.recent.remove(i) {
                self.bytes -= r.raw.len();
            }
        }
    }

    /// The frames whose echo, in some form, starts with `b`.
    fn starting_with(&self, b: u8) -> Vec<(u64, Form)> {
        let form = match b {
            SOH => Form::Raw,
            CARET => Form::Caret,
            _ => return Vec::new(),
        };
        self.recent.iter().map(|r| (r.id, form)).collect()
    }
}

/// A session's writer that records, in its log, each frame written through it.
pub struct EchoRecorder<W: Write> {
    inner: W,
    log: SharedEchoLog,
}

impl<W: Write> EchoRecorder<W> {
    pub fn new(inner: W, log: SharedEchoLog) -> Self {
        Self { inner, log }
    }
}

impl<W: Write> Write for EchoRecorder<W> {
    /// Records only what the inner writer took, so after it is written: a child could read and echo it
    /// first, and that echo would show. The session's input writes with `write_all`, which records first.
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        lock(&self.log).record_at(&buf[..n], Instant::now());
        Ok(n)
    }

    /// Records all of `buf` before writing it, so the echo is never read before the frame is known.
    fn write_all(&mut self, buf: &[u8]) -> std::io::Result<()> {
        lock(&self.log).record_at(buf, Instant::now());
        self.inner.write_all(buf)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

pub struct EchoStripper {
    log: SharedEchoLog,
    /// Output held: the start of the echo of each frame in `matching`, with
    /// any control sequences ConPTY put inside it.
    pending: Vec<u8>,
    /// How many bytes of those frames' echoes `pending` holds.
    matched: usize,
    /// Bytes of a control sequence inside the echo read so far (0: none).
    csi: usize,
    matching: Vec<(u64, Form)>,
    /// When output last came: held bytes are shown once it has been quiet for IDLE_FLUSH.
    last_output: Option<Instant>,
}

impl Default for EchoStripper {
    fn default() -> Self {
        Self::new()
    }
}

impl EchoStripper {
    /// A stripper with a log of its own, which nothing records into (benchmarks, tests).
    pub fn new() -> Self {
        Self::with_log(EchoLog::shared())
    }

    /// Strips echoes of what is recorded in `log`.
    pub fn with_log(log: SharedEchoLog) -> Self {
        Self {
            log,
            pending: Vec::new(),
            matched: 0,
            csi: 0,
            matching: Vec::new(),
            last_output: None,
        }
    }

    /// Bytes are held as the start of an echo: an idle tick, or the end, may show them.
    pub fn holding(&self) -> bool {
        !self.pending.is_empty()
    }

    /// The output has ended: what is held is shown, whatever is still remembered.
    pub fn finish(&mut self) -> Vec<u8> {
        let held = std::mem::take(&mut self.pending);
        self.reset();
        held
    }

    /// Process output bytes, returning all but the echoes.
    pub fn process(&mut self, input: &[u8]) -> Vec<u8> {
        self.process_at(input, Instant::now())
    }

    /// Output `input`, read at `now`, less the echoes. Empty `input` is an idle tick (the reader calls
    /// it every IDLE_FLUSH): what is held is shown once no output has come for IDLE_FLUSH, so a `^` or
    /// SOH that ends the output never waits for more.
    pub fn process_at(&mut self, input: &[u8], now: Instant) -> Vec<u8> {
        if input.is_empty() {
            let quiet = self
                .last_output
                .is_none_or(|t| now.saturating_duration_since(t) >= IDLE_FLUSH);
            if self.pending.is_empty() || !quiet {
                return Vec::new();
            }
            let held = std::mem::take(&mut self.pending);
            self.reset();
            return held;
        }
        self.last_output = Some(now);
        let log = self.log.clone();
        let mut log = lock(&log);
        log.expire(now);
        let mut out = Vec::with_capacity(input.len() + self.pending.len());
        // Held bytes whose frames have since expired are shown first, in their place.
        self.matching.retain(|&(id, _)| log.get(id).is_some());
        if self.matching.is_empty() {
            out.append(&mut self.pending);
            self.reset();
        }
        // Bytes to parse again before the rest of `input`: after a failed match, all but the first held
        // byte, since an echo may begin inside them (a frame may hold `^`). Each failure shows a byte, so
        // this ends.
        let mut again: std::collections::VecDeque<u8> = std::collections::VecDeque::new();
        let mut rest = input.iter();
        while let Some(b) = again.pop_front().or_else(|| rest.next().copied()) {
            if !self.pending.is_empty() {
                if self.inside_csi(b) {
                    continue;
                }
                if self.csi == 0 && self.pending.len() < MAX_HELD {
                    let at = self.matched;
                    self.matching.retain(|&(id, form)| {
                        log.get(id)
                            .is_some_and(|r| r.form(form).get(at) == Some(&b))
                    });
                    if let Some(&(id, _)) = self.matching.iter().find(|&&(id, form)| {
                        log.get(id).is_some_and(|r| r.form(form).len() == at + 1)
                    }) {
                        // A whole echo of a frame written: dropped, and that frame forgotten.
                        log.remove(id);
                        self.reset();
                        continue;
                    }
                    if !self.matching.is_empty() {
                        self.pending.push(b);
                        self.matched += 1;
                        continue;
                    }
                }
                // No longer an echo: the first held byte is output, and the rest, with this byte, are
                // parsed again.
                let held = std::mem::take(&mut self.pending);
                self.reset();
                out.push(held[0]);
                again.push_front(b);
                for &h in held[1..].iter().rev() {
                    again.push_front(h);
                }
                continue;
            }
            let starts = log.starting_with(b);
            if starts.is_empty() {
                out.push(b);
            } else {
                self.pending.push(b);
                self.matched = 1;
                self.matching = starts;
            }
        }
        out
    }

    /// ConPTY draws an echo with cursor moves inside it (`^A ESC[1;3H 1533;… ESC[1;21H ^G`):
    /// a CSI sequence (ESC [ parameters final), up to MAX_CSI bytes, inside a match is held
    /// with it and does not advance it. True if `b` was taken so.
    fn inside_csi(&mut self, b: u8) -> bool {
        match self.csi {
            0 if b == ESC => {}
            0 => return false,
            1 if b == b'[' => {}
            1 => return false,
            n if n >= MAX_CSI => return false,
            _ if (0x20..=0x3f).contains(&b) => {}
            _ if (0x40..=0x7e).contains(&b) => {
                self.pending.push(b);
                self.csi = 0;
                return true;
            }
            _ => return false,
        }
        if self.pending.len() >= MAX_HELD {
            return false;
        }
        self.pending.push(b);
        self.csi += 1;
        true
    }

    fn reset(&mut self) {
        self.pending.clear();
        self.matching.clear();
        self.matched = 0;
        self.csi = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn written(frames: &[&[u8]]) -> (EchoStripper, SharedEchoLog, Instant) {
        let log = EchoLog::shared();
        let now = Instant::now();
        for f in frames {
            lock(&log).record_at(f, now);
        }
        (EchoStripper::with_log(log.clone()), log, now)
    }

    #[test]
    fn strips_raw_soh_frame() {
        let (mut s, _, now) = written(&[b"\x011533;c;h=5:AAAA\x07"]);
        assert_eq!(
            s.process_at(b"hello\x011533;c;h=5:AAAA\x07world", now),
            b"helloworld"
        );
    }

    #[test]
    fn strips_caret_frame() {
        let (mut s, _, now) = written(&[b"\x011533;c;h=5:AAAA\x07"]);
        assert_eq!(
            s.process_at(b"hello^A1533;c;h=5:AAAA^Gworld", now),
            b"helloworld"
        );
    }

    #[test]
    fn strips_conpty_echo_with_cursor_moves_inside() {
        // As ConPTY renders cmd.exe's echo of a reply read by `set /p`.
        let (mut s, _, now) = written(&[b"\x011533;mr;h=Ab1;r=24\x07"]);
        let out = s.process_at(b"\x1b[1;1H^A\x1b[1;3H\x1b[1;3H1533;mr;h=Ab1;r=24\x1b[1;21H\x1b[1;21H^G\x1b[1;23H\r\ngot-it", now);
        assert_eq!(out, b"\x1b[1;1H\x1b[1;23H\r\ngot-it");
    }

    #[test]
    fn a_control_sequence_that_is_not_csi_ends_the_match() {
        let (mut s, _, now) = written(&[b"\x011533;hr;k=1\x07"]);
        assert_eq!(s.process_at(b"^A15\x1b]0;t\x07", now), b"^A15\x1b]0;t\x07");
        let long_csi = format!("^A15\x1b[{}m33;hr;k=1^G", "1;".repeat(40));
        assert_eq!(s.process_at(long_csi.as_bytes(), now), long_csi.as_bytes());
    }

    #[test]
    fn the_old_number_is_not_stripped() {
        let (mut s, _, now) = written(&[b"\x011533;hr;k=1\x07"]);
        assert_eq!(s.process_at(b"^A1338;hr;k=1^G", now), b"^A1338;hr;k=1^G");
    }

    #[test]
    fn each_frame_written_is_stripped_once() {
        let (mut s, _, now) = written(&[b"\x011533;mr;h=1;r=24\x07"]);
        assert_eq!(
            s.process_at(b"^A1533;mr;h=1;r=24^G^A1533;mr;h=1;r=24^G", now),
            b"^A1533;mr;h=1;r=24^G"
        );
    }

    #[test]
    fn a_frame_differing_by_one_byte_is_shown() {
        let (mut s, _, now) = written(&[b"\x011533;mr;h=1;r=24\x07"]);
        assert_eq!(
            s.process_at(b"^A1533;mr;h=1;r=25^G", now),
            b"^A1533;mr;h=1;r=25^G"
        );
        assert_eq!(s.process_at(b"^A1533;mr;h=1;r=24^G", now), b"");
    }

    #[test]
    fn passes_through_non_matching_soh() {
        let mut s = EchoStripper::new();
        let input = b"\x01other stuff";
        let out = s.process(input);
        assert_eq!(out, b"\x01other stuff");
    }

    #[test]
    fn passes_through_non_matching_caret() {
        let (mut s, _, now) = written(&[b"\x011533;hr;k=1\x07"]);
        assert_eq!(s.process_at(b"^Bfoo ^A1337 ^", now), b"^Bfoo ^A1337 ");
        assert_eq!(s.process_at(b"x", now), b"^x");
    }

    #[test]
    fn handles_split_across_reads() {
        let (mut s, _, now) = written(&[b"\x011533;c;h=5:AAAA\x07"]);
        let mut combined = s.process_at(b"hello\x0115", now);
        combined.extend_from_slice(&s.process_at(b"33;c;h=5:AAAA\x07world", now));
        assert_eq!(combined, b"helloworld");
    }

    #[test]
    fn frames_are_recorded_across_writes_and_only_whole() {
        let log = EchoLog::shared();
        let now = Instant::now();
        {
            let mut l = lock(&log);
            l.record_at(b"keys\x011533;hr;", now);
            l.record_at(b"k=1\x07more", now);
            l.record_at(b"\x011533;bad\x1b\x07", now); // ESC inside: no frame
            l.record_at(b"\x011533;\x011533;sr;k=AAAAAA\x07", now); // a SOH restarts
            l.record_at(b"\x01 1533;x\x07", now);
        }
        let l = lock(&log);
        let frames: Vec<&[u8]> = l.recent.iter().map(|r| r.raw.as_slice()).collect();
        assert_eq!(
            frames,
            vec![
                &b"\x011533;hr;k=1\x07"[..],
                &b"\x011533;sr;k=AAAAAA\x07"[..]
            ]
        );
    }

    #[test]
    fn a_frame_longer_than_the_limit_is_not_recorded() {
        let log = EchoLog::shared();
        let mut frame = b"\x011533;x;k=1:".to_vec();
        frame.resize(MAX_FRAME, b'A');
        frame.push(BEL);
        lock(&log).record_at(&frame, Instant::now());
        assert!(lock(&log).recent.is_empty());
    }

    #[test]
    fn the_log_holds_256_kib_of_messages() {
        // RFC 2.6 counts the messages written, not their two echo forms.
        let log = EchoLog::shared();
        let now = Instant::now();
        for n in 0..4 {
            let mut frame = format!("\x011533;x;k={n}:").into_bytes();
            frame.resize(60000, b'A');
            frame.push(BEL);
            lock(&log).record_at(&frame, now);
        }
        assert_eq!(
            lock(&log).recent.len(),
            4,
            "240,000 bytes of messages are within 256 KiB"
        );
    }

    #[test]
    fn an_echo_that_starts_inside_held_bytes_is_found() {
        // A frame may hold ^ (printable): its echo can begin inside bytes held for a match that failed.
        let (mut s, _, now) = written(&[b"\x011533;x;k=^A1\x07"]);
        assert_eq!(
            s.process_at(b"^A1533;x;k=^A1533;x;k=^A1^G.", now),
            b"^A1533;x;k=."
        );
    }

    #[test]
    fn the_log_is_bounded() {
        let log = EchoLog::shared();
        let now = Instant::now();
        for n in 0..1000 {
            lock(&log).record_at(format!("\x011533;hr;k={n}\x07").as_bytes(), now);
        }
        let mut big = b"\x011533;x;k=1:".to_vec();
        big.resize(60000, b'A');
        big.push(BEL);
        for _ in 0..10 {
            lock(&log).record_at(&big, now);
        }
        let l = lock(&log);
        assert!(l.recent.len() <= MAX_RECENT);
        assert!(l.bytes <= MAX_RECENT_BYTES);
    }

    #[test]
    fn an_echo_after_the_window_is_shown() {
        let (mut s, _, now) = written(&[b"\x011533;hr;k=1\x07"]);
        let later = now + ECHO_WINDOW + Duration::from_millis(1);
        assert_eq!(s.process_at(b"^A1533;hr;k=1^G", later), b"^A1533;hr;k=1^G");
    }

    #[test]
    fn a_held_caret_shows_after_50_ms_with_no_more_output() {
        // A reply was written and never echoed (a raw-mode reader), and the output ends in ^ or SOH.
        let (mut s, _, now) = written(&[b"\x011533;hr;k=1\x07"]);
        assert_eq!(s.process_at(b"$ ^", now), b"$ ");
        assert_eq!(
            s.process_at(b"", now + Duration::from_millis(20)),
            b"",
            "not idle long enough yet"
        );
        assert_eq!(s.process_at(b"", now + IDLE_FLUSH), b"^");
        assert_eq!(
            s.process_at(b"x\x01", now + Duration::from_millis(60)),
            b"x"
        );
        assert_eq!(
            s.process_at(b"", now + Duration::from_millis(60) + IDLE_FLUSH),
            b"\x01"
        );
        // An idle tick with nothing held gives nothing.
        assert_eq!(s.process_at(b"", now + Duration::from_secs(1)), b"");
    }

    #[test]
    fn held_bytes_show_once_their_frame_expires() {
        let (mut s, _, now) = written(&[b"\x011533;hr;k=1\x07"]);
        assert_eq!(s.process_at(b"$ ^A15", now), b"$ ");
        let later = now + ECHO_WINDOW + Duration::from_millis(1);
        assert_eq!(s.process_at(b"x", later), b"^A15x");
    }

    #[test]
    fn output_quoting_a_frame_the_terminal_never_wrote_is_shown() {
        // e.g. `type src\protocol\stream.ts`, whose comments hold ^A1533; and ^G
        let (mut s, _, now) = written(&[b"\x011533;hr;k=1\x07"]);
        let text = b"// echoes appear as ^A1533;...^G in the output\r\n";
        assert_eq!(s.process_at(text, now), text.to_vec());
    }

    #[test]
    fn an_unterminated_header_does_not_hide_later_output() {
        let mut s = EchoStripper::new();
        assert_eq!(s.process(b"a^A1533;b"), b"a^A1533;b".to_vec());
        assert_eq!(s.process(b"\x011533;c"), b"\x011533;c".to_vec());
        assert_eq!(s.process(b"more"), b"more".to_vec());
    }

    #[test]
    fn an_echo_cut_short_is_shown_and_never_holds_more_than_a_frame() {
        let mut frame = b"\x011533;x;k=1;i=0:".to_vec();
        frame.resize(60000, b'A');
        frame.push(BEL);
        let (mut s, _, now) = written(&[&frame]);
        let mut echo = b"^A".to_vec();
        echo.extend_from_slice(&frame[1..frame.len() - 1]);
        let mut out = s.process_at(&echo, now);
        assert!(s.pending.len() <= MAX_HELD);
        out.extend(s.process_at(b"BBBB", now));
        let mut expected = echo.clone();
        expected.extend_from_slice(b"BBBB");
        assert_eq!(out, expected);
    }

    #[test]
    fn a_lone_caret_or_soh_at_the_end_of_a_read_is_shown_at_once() {
        let mut s = EchoStripper::new();
        assert_eq!(s.process(b"x^"), b"x^".to_vec());
        assert_eq!(s.process(b"y\x01"), b"y\x01".to_vec());
    }

    #[test]
    fn normal_data_passes_through() {
        let mut s = EchoStripper::new();
        let input = b"just normal terminal data\x1b[32mgreen\x1b[0m";
        let out = s.process(input);
        assert_eq!(out, input.to_vec());
    }

    #[test]
    fn the_recorder_records_what_it_writes() {
        let log = EchoLog::shared();
        let mut w = EchoRecorder::new(Vec::new(), log.clone());
        w.write_all(b"ls\r\x011533;mr;h=7\x07").unwrap();
        let mut s = EchoStripper::with_log(log);
        assert_eq!(s.process(b"ls\r\n^A1533;mr;h=7^G$ "), b"ls\r\n$ ");
    }

    /// xorshift64*: seeded, deterministic.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
        }
        fn below(&mut self, n: usize) -> usize {
            (self.next() % n as u64) as usize
        }
    }

    const PIECES: &[&[u8]] = &[
        b"^",
        b"^A",
        b"^A1533;",
        b"^G",
        b"\x01",
        b"\x011533;",
        b"\x07",
        b"1533;",
        b"hr;k=",
        b"abc",
        b"\r\n",
        b"\x1b[0m",
    ];

    fn noise(r: &mut Rng, len: usize) -> Vec<u8> {
        let mut v = Vec::new();
        while v.len() < len {
            if r.below(3) == 0 {
                v.push(r.next() as u8);
            } else {
                v.extend_from_slice(PIECES[r.below(PIECES.len())]);
            }
        }
        v
    }

    /// Output made of noise and echoes of frames written: every echo, and only those, is removed,
    /// however the output is cut into reads, and the stripper never holds more than one frame.
    #[test]
    fn fuzz_only_echoes_of_written_frames_are_removed() {
        let cases = if std::env::var("TERMPAPER_FUZZ").as_deref() == Ok("heavy") {
            20000
        } else {
            400
        };
        for seed in 1..=cases {
            let mut r = Rng((seed as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15));
            let mut frames: Vec<Vec<u8>> = Vec::new();
            for n in 0..1 + r.below(4) {
                frames.push(format!("\x011533;hr;k={}{}\x07", n, r.below(1000)).into_bytes());
            }
            let refs: Vec<&[u8]> = frames.iter().map(|f| f.as_slice()).collect();
            let (mut s, _, now) = written(&refs);
            let mut input = Vec::new();
            let mut expected = Vec::new();
            for f in &frames {
                let len = r.below(40);
                let n = noise(&mut r, len);
                input.extend_from_slice(&n);
                expected.extend_from_slice(&n);
                // Noise must not run into the echo (a SOH or ^ last would start a different match).
                input.push(b'.');
                expected.push(b'.');
                let echo: Vec<u8> = if r.below(2) == 0 {
                    f.clone()
                } else {
                    [&b"^A"[..], &f[1..f.len() - 1], b"^G"].concat()
                };
                // ConPTY's cursor moves, now and then, inside the echo.
                for (i, &b) in echo.iter().enumerate() {
                    if i > 0 && r.below(8) == 0 {
                        input.extend_from_slice(format!("\x1b[1;{}H", r.below(80)).as_bytes());
                    }
                    input.push(b);
                }
            }
            input.push(b'.');
            expected.push(b'.');
            let mut out = Vec::new();
            let mut at = 0;
            while at < input.len() {
                let n = 1 + r.below(16.min(input.len() - at));
                out.extend(s.process_at(&input[at..at + n], now));
                assert!(s.pending.len() <= MAX_HELD);
                at += n;
            }
            assert_eq!(out, expected, "seed {seed}");
        }
    }

    /// Random output with no frame written passes through unchanged, byte for byte, read by read.
    #[test]
    fn fuzz_nothing_written_nothing_removed() {
        let mut r = Rng(42);
        let mut s = EchoStripper::new();
        for _ in 0..200 {
            let len = 1 + r.below(200);
            let n = noise(&mut r, len);
            assert_eq!(s.process(&n), n);
        }
    }
}
