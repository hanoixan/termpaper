use crate::flow::{Flow, Paced, OUTPUT_HIGH_WATER, READ_CHUNK};
use crate::input::{Input, Progress};
use crate::pty::{self, PtySession};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

/// What a session sends the window showing it.
#[derive(Clone, Debug, PartialEq)]
pub enum Out {
    /// Output, echo stripped.
    Data(Vec<u8>),
    /// A new foreground process group (POSIX), sent before the output read with it (RFC 6.6), and whether it
    /// is the pane's own process's (the shell's: its group leader is the child Termpaper started).
    Foreground(i32, bool),
    /// The child exited, with its code (None if it could not be read); last.
    Exit(Option<u32>),
    /// To the window releasing the session: what came before this is all it
    /// gets; what follows is held for the window that takes the session.
    Held,
    /// To the window: the output kept for a crashed page (`TAIL_ASK` past its last checkpoint) is
    /// growing; checkpoint the window soon, so less is kept and replayed.
    Checkpoint,
}

/// The most output a session keeps for its window's page past that page's last checkpoint
/// (`Owner::checkpointed`), for a page that crashes: the page that comes back replays it over the
/// checkpoint's buffer (`rewind`). Beyond it the oldest goes, and the replay says how much is missing.
pub const TAIL_LIMIT: usize = 4 << 20;

/// Past its window's last checkpoint by this much, a session asks for another (`Out::Checkpoint`).
pub const TAIL_ASK: u64 = 1 << 20;

/// Written first in a replay that is missing output (`TAIL_LIMIT`).
fn lost_marker(bytes: u64) -> Out {
    Out::Data(
        format!("\r\n\x1b[2m[{bytes} bytes of output lost while the page came back]\x1b[0m\r\n")
            .into_bytes(),
    )
}

/// Sends a session's `Out` to the window it is attached to (its pane's
/// channel, see `Owner::attach`).
pub type Emit = Arc<dyn Fn(Out) + Send + Sync>;

/// The most output a moving session keeps for the window that takes it; the
/// oldest goes first, and the window is told how much went. Above what the
/// watermark lets through (see `flow`), so in practice none goes.
pub const HOLD_LIMIT: usize = 2 << 20;
const _: () = assert!(HOLD_LIMIT >= OUTPUT_HIGH_WATER + READ_CHUNK);

/// The most output one held message carries once flushed.
const HELD_MESSAGE_LIMIT: usize = 256 << 10;

/// Output kept while a session moves to another window.
#[derive(Default)]
struct Held {
    queue: VecDeque<Out>,
    /// Bytes of `Data` in `queue`.
    bytes: usize,
    /// Bytes dropped to keep within `HOLD_LIMIT`.
    dropped: usize,
}

impl Held {
    fn push(&mut self, out: Out) {
        match (out, self.queue.back_mut()) {
            // A run of output goes as few messages, not one a read (a flood held a moment was
            // thousands of them: see `flow`).
            (Out::Data(data), Some(Out::Data(last)))
                if last.len() + data.len() <= HELD_MESSAGE_LIMIT =>
            {
                self.bytes += data.len();
                last.extend_from_slice(&data);
            }
            (out, _) => {
                if let Out::Data(data) = &out {
                    self.bytes += data.len();
                }
                self.queue.push_back(out);
            }
        }
        // The oldest output goes first, cut to the bytes over the limit.
        while self.bytes > HOLD_LIMIT {
            let Some(Out::Data(data)) = self.queue.iter_mut().find(|o| matches!(o, Out::Data(_)))
            else {
                break;
            };
            let cut = (self.bytes - HOLD_LIMIT).min(data.len());
            data.drain(..cut);
            self.bytes -= cut;
            self.dropped += cut;
            if data.is_empty() {
                let pos = self.queue.iter().position(|o| *o == Out::Data(Vec::new()));
                if let Some(pos) = pos {
                    self.queue.remove(pos);
                }
            }
        }
    }
}

/// Written first when output was dropped while the tab moved.
fn dropped_marker(bytes: usize) -> Out {
    Out::Data(
        format!("\r\n\x1b[2m[{bytes} bytes of output dropped while the tab moved]\x1b[0m\r\n")
            .into_bytes(),
    )
}

/// The window a session belongs to: its output goes there, and closing or
/// reloading that window ends it, unless it is moving (torn off, not yet
/// adopted by another window). Shared with the session's output callbacks,
/// so output follows an adoption. Its `flow` paces the session's reading of
/// its pty to what the window has parsed.
#[derive(Clone, Default)]
pub struct Owner(Arc<OwnerShared>);

#[derive(Default)]
struct OwnerShared {
    state: Mutex<OwnerState>,
    flow: Flow,
}

#[derive(Default)]
struct OwnerState {
    label: Option<String>,
    moving: bool,
    /// The window opened to adopt it, once known.
    target: Option<String>,
    /// Counts releases, so a wait for a claim ends only the release it began with.
    releases: u64,
    /// Output (and the exit) kept from release until the adopting window takes it.
    held: Option<Held>,
    /// How the session's output is sent, once it has started, and its channel (`attach`).
    emit: Option<Emit>,
    epoch: u64,
    /// Output read while the window has `MESSAGE_HIGH_WATER` messages to acknowledge: it goes as one
    /// message once it has acknowledged one (see `flow`).
    kept: Vec<u8>,
    /// Bytes of output sent to windows so far (every `Out::Data` emitted, in order): the session's
    /// place in its output, which a checkpoint names (`offset_of`).
    emitted: u64,
    /// `emitted` as each recent channel was attached, by its epoch: a page's place in its channel's
    /// output, made the session's (`offset_of`).
    bases: VecDeque<(u64, u64)>,
    /// The output emitted from `tail_from` on (at most `TAIL_LIMIT`), kept for a page that crashes.
    tail: VecDeque<u8>,
    tail_from: u64,
    /// Where the window's last checkpoint of the session is; None before its first.
    mark: Option<u64>,
    /// A checkpoint was asked for (`Out::Checkpoint`) and has not come yet.
    asked: bool,
}

impl OwnerState {
    /// `data` was emitted to the window: counted, and kept in the tail. True when a checkpoint is to
    /// be asked for now (`TAIL_ASK` past the last one, not yet asked).
    fn emitted_data(&mut self, data: &[u8]) -> bool {
        self.emitted += data.len() as u64;
        self.tail.extend(data);
        if self.tail.len() > TAIL_LIMIT {
            let cut = self.tail.len() - TAIL_LIMIT;
            self.tail.drain(..cut);
            self.tail_from += cut as u64;
        }
        let since = self.emitted - self.mark.unwrap_or(0).max(self.tail_from).min(self.emitted);
        if since >= TAIL_ASK && !self.asked {
            self.asked = true;
            return true;
        }
        false
    }
}

/// `lock()`, recovering the data from a thread that panicked holding it
/// (logged once, see `applog::recovered`).
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(crate::applog::recovered)
}

/// An `Owner` that does not keep its session (the stall watch's).
pub struct WeakOwner(std::sync::Weak<OwnerShared>);

impl WeakOwner {
    pub fn upgrade(&self) -> Option<Owner> {
        self.0.upgrade().map(Owner)
    }
}

impl Owner {
    pub fn new(label: &str) -> Self {
        let owner = Self::default();
        owner.lock().label = Some(label.to_string());
        owner
    }

    fn lock(&self) -> MutexGuard<'_, OwnerState> {
        lock(&self.0.state)
    }

    pub fn downgrade(&self) -> WeakOwner {
        WeakOwner(Arc::downgrade(&self.0))
    }

    /// The pacing of the session's output (see `flow`).
    pub fn flow(&self) -> &Flow {
        &self.0.flow
    }

    /// The owning window's label; None for a session made outside a window.
    #[cfg(test)]
    pub fn label(&self) -> Option<String> {
        self.lock().label.clone()
    }

    /// The owning window's label, and whether the session is moving to another window (the self-test reads it).
    pub fn describe(&self) -> (Option<String>, bool) {
        let state = self.lock();
        (state.label.clone(), state.moving)
    }

    fn ended_with(&self, label: &str) -> bool {
        let state = self.lock();
        !state.moving && state.label.as_deref() == Some(label)
    }

    fn moving_to(&self, label: &str) -> bool {
        let state = self.lock();
        state.moving && state.target.as_deref() == Some(label)
    }

    /// Sends `out` to the window (with the emitter attached), or keeps it while
    /// held. True if sent now (output past `MESSAGE_HIGH_WATER` messages
    /// unacknowledged goes with the next acknowledgment, see `ack`). Sent under
    /// the lock, so nothing overtakes a flush. Output counts as unacknowledged either way.
    pub fn send(&self, out: Out) -> bool {
        let mut state = self.lock();
        if let Some(held) = state.held.as_mut() {
            if let Out::Data(data) = &out {
                self.0.flow.sent(data.len());
            }
            held.push(out);
            return false;
        }
        if let Out::Data(data) = out {
            self.0.flow.kept(data.len());
            if state.kept.is_empty() {
                state.kept = data;
            } else {
                state.kept.extend_from_slice(&data);
            }
            if self.0.flow.message_room() {
                self.release(&mut state);
            }
            return true;
        }
        self.release(&mut state);
        if let Some(emit) = &state.emit {
            emit(out);
        }
        true
    }

    /// Sends the output kept (see `send`), as one message.
    fn release(&self, state: &mut OwnerState) {
        if state.kept.is_empty() {
            return;
        }
        let data = std::mem::take(&mut state.kept);
        self.0.flow.released(data.len());
        let ask = state.emitted_data(&data);
        if let Some(emit) = &state.emit {
            emit(Out::Data(data));
            if ask {
                emit(Out::Checkpoint);
            }
        }
    }

    /// The window has parsed `bytes` more of the output sent through its channel `epoch`: reading
    /// resumes once it has caught up, and output kept goes once a message is acknowledged.
    pub fn ack(&self, epoch: u64, bytes: usize) {
        self.0.flow.ack(epoch, bytes);
        let mut state = self.lock();
        if state.held.is_none() && self.0.flow.message_room() {
            self.release(&mut state);
        }
    }

    /// The session's output is sent with `emit` (the window's channel, `epoch`)
    /// from now on; what an earlier emitter sent no longer counts as unacknowledged.
    pub fn attach(&self, emit: Emit, epoch: u64) {
        let mut state = self.lock();
        // What was kept was on its way to the emitter before this one.
        self.release(&mut state);
        state.emit = Some(emit);
        state.epoch = epoch;
        let base = state.emitted;
        state.bases.push_back((epoch, base));
        if state.bases.len() > 8 {
            state.bases.pop_front();
        }
        let held = state.held.iter().flat_map(|h| h.queue.iter());
        self.0.flow.restart(
            epoch,
            held.filter_map(|out| match out {
                Out::Data(data) => Some(data.len()),
                _ => None,
            }),
        );
    }

    /// From now on output is kept, until `flush`. The window it was going to
    /// gets `Out::Held` after the last of it (once, as holding starts).
    pub fn hold(&self) {
        let mut state = self.lock();
        if state.held.is_some() {
            return;
        }
        self.release(&mut state);
        state.held = Some(Held::default());
        if let Some(emit) = &state.emit {
            emit(Out::Held);
        }
    }

    /// Output is being kept (the session is moving between windows).
    pub fn holding(&self) -> bool {
        self.lock().held.is_some()
    }

    /// Makes `label` the window, no longer moving (output stays held until `flush`).
    pub fn adopt(&self, label: &str) {
        let mut state = self.lock();
        state.label = Some(label.to_string());
        state.moving = false;
        state.target = None;
    }

    /// Sends what was kept, in order, through the emitter attached, and stops
    /// keeping: what comes next goes straight there. True if the exit was among it.
    pub fn flush(&self) -> bool {
        let mut state = self.lock();
        let Some(held) = state.held.take() else {
            return false;
        };
        let Some(emit) = &state.emit else {
            return held.queue.iter().any(|o| matches!(o, Out::Exit(_)));
        };
        let marker = (held.dropped > 0).then(|| dropped_marker(held.dropped));
        // The new channel counts what it is sent now, the marker too: output dropped since `attach`
        // was counted there and is never sent. Nothing came through it before this.
        let sizes = marker.iter().chain(held.queue.iter());
        self.0.flow.restart(
            state.epoch,
            sizes.filter_map(|out| match out {
                Out::Data(data) => Some(data.len()),
                _ => None,
            }),
        );
        let emit = emit.clone();
        if let Some(marker) = marker {
            if let Out::Data(data) = &marker {
                state.emitted_data(data);
            }
            emit(marker);
        }
        let mut exited = false;
        for out in held.queue {
            exited |= matches!(out, Out::Exit(_));
            if let Out::Data(data) = &out {
                state.emitted_data(data);
            }
            emit(out);
        }
        exited
    }

    /// Puts `out` among what is held (the session is held: restart.rs, making a session again).
    pub fn push_held(&self, out: Out) {
        if let Some(held) = self.lock().held.as_mut() {
            held.push(out);
        }
    }

    /// What is held, taken (restart.rs: the session goes to another process).
    pub fn take_held(&self) -> Vec<Out> {
        let mut state = self.lock();
        let Some(held) = state.held.as_mut() else {
            return Vec::new();
        };
        let mut out: Vec<Out> = Vec::new();
        if held.dropped > 0 {
            out.push(dropped_marker(held.dropped));
            held.dropped = 0;
        }
        out.extend(held.queue.drain(..));
        held.bytes = 0;
        out
    }

    /// The session's place in its output (as `emitted` counts it) for a page that has parsed `parsed`
    /// bytes of what its channel `epoch` sent; None if that channel is not one of the recent ones.
    pub fn offset_of(&self, epoch: u64, parsed: u64) -> Option<u64> {
        let state = self.lock();
        let base = state.bases.iter().rev().find(|(e, _)| *e == epoch)?.1;
        Some(base + parsed).filter(|o| *o <= state.emitted)
    }

    /// The window checkpointed the session at `offset` (its buffer as it was there): the output before
    /// it is no longer kept, and another checkpoint may be asked for.
    pub fn checkpointed(&self, offset: u64) {
        let mut state = self.lock();
        let offset = offset.min(state.emitted);
        if offset > state.tail_from {
            let cut = ((offset - state.tail_from) as usize).min(state.tail.len());
            state.tail.drain(..cut);
            state.tail_from += cut as u64;
        }
        state.mark = Some(offset);
        state.asked = false;
    }

    /// While held (its page crashed): the output from `from` on that its window was sent, put back
    /// before what was held since, so the page that comes back, given the checkpoint at `from`, sees
    /// everything after it. What the tail no longer has is said (`lost_marker`). The bytes lost.
    pub fn rewind(&self, from: u64) -> u64 {
        let mut state = self.lock();
        let tail_from = state.tail_from;
        let emitted = state.emitted;
        let from = from.min(emitted);
        let lost = tail_from.saturating_sub(from);
        let start = (from.max(tail_from) - tail_from) as usize;
        let replay: Vec<u8> = state.tail.iter().skip(start).copied().collect();
        let Some(held) = state.held.as_mut() else {
            return lost;
        };
        let mut front: Vec<Out> = Vec::new();
        if lost > 0 {
            front.push(lost_marker(lost));
        }
        for chunk in replay.chunks(HELD_MESSAGE_LIMIT) {
            front.push(Out::Data(chunk.to_vec()));
        }
        for out in front.into_iter().rev() {
            if let Out::Data(data) = &out {
                held.bytes += data.len();
            }
            held.queue.push_front(out);
        }
        lost
    }

    fn may_flush(&self, label: &str) -> bool {
        let state = self.lock();
        !state.moving && state.label.as_deref() == Some(label)
    }
}

/// How long a torn-off session waits for a window it was dropped on: one adopts it at once, or none will.
pub const CLAIM_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// How long it waits for a window opened for it, which may load slowly (that
/// window closing or reloading first ends it anyway).
pub const CLAIM_WAIT_FOR_NEW_WINDOW: std::time::Duration = std::time::Duration::from_secs(120);

/// How long a torn-off session waits for a window to adopt it before it ends.
pub fn claim_within(target: Option<&str>) -> std::time::Duration {
    if target.is_some() {
        CLAIM_WAIT_FOR_NEW_WINDOW
    } else {
        CLAIM_WAIT
    }
}

/// Windows whose page has loaded: a second load of one is a reload.
#[derive(Default)]
pub struct ReadyWindows(Mutex<std::collections::HashSet<String>>);

impl ReadyWindows {
    /// Window `label`'s page has loaded; true if it had loaded before (a reload).
    pub fn reloaded(&self, label: &str) -> bool {
        !lock(&self.0).insert(label.to_string())
    }

    /// Window `label` is gone.
    pub fn forget(&self, label: &str) {
        lock(&self.0).remove(label);
    }
}

/// A live session, shared: the map's lock is held only to find it, never
/// while it is used, so one session's slow pty holds up no other.
struct Entry {
    /// Fixed for the session's life (what it points at changes, see `Owner`).
    owner: Owner,
    /// Written on a thread of its own (see `input`).
    input: Input,
    /// The input-direction frames recently written, whose echo the output drops (see `echo_strip`).
    echo: crate::echo_strip::SharedEchoLog,
    /// Its last Enter and prompt, for page recycling (pane_idle.rs).
    prompts: Arc<crate::pane_idle::Prompts>,
    pty: Mutex<PtySession>,
}

impl Drop for Entry {
    /// The last user of the session is done: its input thread stops, then
    /// (as `pty` drops) its pseudo console closes.
    fn drop(&mut self) {
        self.input.close();
    }
}

type Entries = Mutex<HashMap<String, Arc<Entry>>>;

/// What a session's transform is given (see `SessionManager::start_with_ticks`).
pub enum Chunk<'a> {
    /// A read of the session's output.
    Data(&'a [u8]),
    /// Output has been quiet for a tick, and the transform said it holds something.
    Idle,
    /// The output has ended (the exit follows).
    End,
}

/// Idle ticks for a transform that holds output back (the echo stripper): every `every`, while it sets
/// `wanted`.
pub struct Ticks {
    pub every: std::time::Duration,
    pub wanted: Arc<AtomicBool>,
}

type Transform = Box<dyn FnMut(Chunk) -> Vec<Out> + Send>;

/// A started session's transform, shared by its read loop and its ticker.
struct TickState {
    transform: Mutex<Transform>,
    /// Cleared, under the transform's lock, once the end has been given.
    reading: AtomicBool,
    /// The ticker parks on this while nothing is wanted.
    wake: Mutex<()>,
    woken: Condvar,
    wanted: Option<Arc<AtomicBool>>,
}

impl TickState {
    fn wanted(&self) -> bool {
        self.wanted
            .as_ref()
            .is_some_and(|w| w.load(Ordering::SeqCst))
    }

    /// Wakes the ticker to look again (taken under its lock, so no wake is lost).
    fn nudge(&self) {
        let _wake = lock(&self.wake);
        self.woken.notify_all();
    }
}

/// The read loop's handle on the transform: each read goes through it, and when the loop ends (dropping
/// it, before the exit is sent) the transform gets `Chunk::End` and the ticker stops.
struct Ended {
    state: Arc<TickState>,
    owner: Owner,
}

impl Ended {
    fn read(&self, data: &[u8]) {
        let mut transform = lock(&self.state.transform);
        for out in transform(Chunk::Data(data)) {
            self.owner.send(out);
        }
        drop(transform);
        if self.state.wanted() {
            self.state.nudge();
        }
    }
}

impl Drop for Ended {
    fn drop(&mut self) {
        let mut transform = lock(&self.state.transform);
        for out in transform(Chunk::End) {
            self.owner.send(out);
        }
        self.state.reading.store(false, Ordering::SeqCst);
        drop(transform);
        self.state.nudge();
    }
}

/// The ticker: parked while the transform holds nothing; otherwise an idle tick every `every`, skipped
/// while the window is behind or the session held. Ends with the output.
fn tick_loop(state: &TickState, owner: &Owner, every: std::time::Duration) {
    loop {
        {
            let mut wake = lock(&state.wake);
            while state.reading.load(Ordering::SeqCst) && !state.wanted() {
                wake = state
                    .woken
                    .wait(wake)
                    .unwrap_or_else(crate::applog::recovered);
            }
        }
        std::thread::sleep(every);
        let mut transform = lock(&state.transform);
        if !state.reading.load(Ordering::SeqCst) {
            return; // the end has been given: nothing after it
        }
        if owner.flow().behind() || owner.holding() {
            continue;
        }
        for out in transform(Chunk::Idle) {
            owner.send(out);
        }
    }
}

pub struct SessionManager {
    sessions: Arc<Entries>,
    /// Sessions whose child exited and whose exit has not reached a window
    /// (held while moving): kept, by id, until a window takes it.
    ended: Arc<Mutex<HashMap<String, Owner>>>,
}

/// Why a session call failed. Its text is what the window is told (the commands' `String`).
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum SessionError {
    #[error("Session not found: {0}")]
    NotFound(String),
    #[error(transparent)]
    Input(#[from] crate::input::InputError),
    /// The pseudo terminal's own error, as portable-pty words it.
    #[error("{0}")]
    Pty(String),
}

impl From<SessionError> for String {
    fn from(e: SessionError) -> Self {
        e.to_string()
    }
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            ended: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn entry(&self, id: &str) -> Result<Arc<Entry>, SessionError> {
        lock(&self.sessions)
            .get(id)
            .cloned()
            .ok_or_else(|| SessionError::NotFound(id.to_string()))
    }

    /// A live session's owner, or an ended one's whose exit is still held.
    pub fn owner(&self, id: &str) -> Option<Owner> {
        self.owner_of(id)
    }

    /// A session on its way to another window, taken out of this run for the next (restart.rs): its
    /// reader cut (waiting up to `within`), what it held taken, and its handles as this process has them.
    /// It is this run's no more: nothing here ends it (its entry is kept from dropping, which would close
    /// it), and an exit of this run leaves it be. None if it is not on its way (or not there).
    pub fn take_moving(
        &self,
        id: &str,
        within: std::time::Duration,
    ) -> Option<crate::restart::MovedSession> {
        let entry = lock(&self.sessions).get(id).cloned();
        if let Some(entry) = entry {
            if !entry.owner.lock().moving {
                return None;
            }
            lock(&self.sessions).remove(id);
            if !entry.owner.flow().cut(within) {
                crate::applog::warn(&format!(
                    "restart: session {id}'s reader did not stop in time"
                ));
            }
            let (held, exited, code) = crate::restart::held_parts(entry.owner.take_held());
            let moved = {
                let pty = lock(&entry.pty);
                let size = pty.master.get_size().ok();
                crate::restart::MovedSession {
                    id: id.to_string(),
                    held,
                    exited,
                    code,
                    cols: size.map_or(80, |s| s.cols),
                    rows: size.map_or(24, |s| s.rows),
                    history_token: pty.history_token.clone(),
                    handles: if exited {
                        None
                    } else {
                        crate::restart::handles_of(&pty)
                    },
                }
            };
            // Its pseudo console and its input are the next run's: never closed here.
            std::mem::forget(entry);
            return Some(moved);
        }
        // Ended, its exit held for the window that takes it.
        let owner = lock(&self.ended).remove(id)?;
        let (held, _, code) = crate::restart::held_parts(owner.take_held());
        Some(crate::restart::MovedSession {
            id: id.to_string(),
            held,
            exited: true,
            code,
            cols: 80,
            rows: 24,
            ..Default::default()
        })
    }

    /// The session's output is held (moving between windows, or made again by a restart).
    pub fn holding(&self, id: &str) -> bool {
        self.owner_of(id).is_some_and(|o| o.holding())
    }

    /// A session that ended, its output and exit held for the window that takes it (restart.rs).
    pub fn insert_ended(&self, id: String, owner: Owner) {
        lock(&self.ended).insert(id, owner);
    }

    /// The session is running and window `label`'s, not on its way to another.
    pub fn owned_by(&self, id: &str, label: &str) -> bool {
        lock(&self.sessions)
            .get(id)
            .is_some_and(|e| e.owner.ended_with(label))
    }

    /// A live session's owner, or an ended one's whose exit is still held.
    fn owner_of(&self, id: &str) -> Option<Owner> {
        let live = lock(&self.sessions).get(id).map(|e| e.owner.clone());
        live.or_else(|| lock(&self.ended).get(id).cloned())
    }

    /// Adds a session; its input is written from now on (see `write`).
    pub fn insert(&self, id: String, mut session: PtySession) {
        let echo = crate::echo_strip::EchoLog::shared();
        let writer = std::mem::replace(&mut session.writer, Box::new(std::io::sink()));
        let input = Input::start(Box::new(crate::echo_strip::EchoRecorder::new(
            crate::stall::Timed::new(writer, session.owner.flow().probe().clone()),
            echo.clone(),
        )));
        let entry = Entry {
            owner: session.owner.clone(),
            input,
            echo,
            prompts: Arc::default(),
            pty: Mutex::new(session),
        };
        lock(&self.sessions).insert(id, Arc::new(entry));
    }

    /// Runs `f` on the session, holding its own lock only.
    pub fn with_session<F, R>(&self, id: &str, f: F) -> Result<R, SessionError>
    where
        F: FnOnce(&mut PtySession) -> R,
    {
        let entry = self.entry(id)?;
        let mut session = lock(&entry.pty);
        Ok(f(&mut session))
    }

    /// Queues `data` for the session's child, after what is queued already
    /// (see `Input::write`); returns at once.
    pub fn write(&self, id: &str, data: &[u8]) -> Result<Progress, SessionError> {
        crate::pty_capture::input(id, data);
        let entry = self.entry(id)?;
        entry.prompts.input(data);
        Ok(entry.input.write(data)?)
    }

    /// The session's input, to write to from its reader (`conpty_hello`'s answers).
    #[cfg(windows)]
    pub fn input_of(&self, id: &str) -> Result<crate::input::Input, SessionError> {
        Ok(self.entry(id)?.input.clone())
    }

    /// The frames recently written to the session, for its output's echo stripper.
    pub fn echo_log(&self, id: &str) -> Result<crate::echo_strip::SharedEchoLog, SessionError> {
        Ok(self.entry(id)?.echo.clone())
    }

    /// How far the session's input has got.
    pub fn input_progress(&self, id: &str) -> Result<Progress, SessionError> {
        Ok(self.entry(id)?.input.progress())
    }

    /// Drops the session's input not yet written; how many bytes.
    pub fn cancel_input(&self, id: &str) -> Result<u64, SessionError> {
        Ok(self.entry(id)?.input.cancel())
    }

    /// Resizes the session's pseudo terminal, unless a later resize (a
    /// higher `seq`, counted by the window) has been applied: resizes may
    /// arrive out of order, and the last one asked for must win.
    pub fn resize(
        &self,
        id: &str,
        seq: u64,
        size: portable_pty::PtySize,
    ) -> Result<(), SessionError> {
        self.with_session(id, |s| {
            if seq <= s.resized {
                return Ok(());
            }
            s.resized = seq;
            let probe = s.owner.flow().probe().clone();
            crate::pty_capture::resize(id, size.rows, size.cols);
            probe
                .resize(|| s.master.resize(size))
                .map_err(|e| SessionError::Pty(e.to_string()))
        })?
    }

    /// Starts a session's output: `transform` gets each chunk and returns what
    /// the window gets, in order, and `emit` (the window's channel, `epoch`)
    /// sends that, and the child's exit once after the last output, or they
    /// are kept while the session is held (see `flush`). The pty is read only
    /// while the window keeps up (see `ack`). When the child exits the session
    /// is removed, which closes its pseudo console. False if already started.
    #[cfg(test)] // the app starts sessions with ticks (`start_with_ticks`)
    pub fn start(
        &self,
        id: &str,
        mut transform: impl FnMut(&[u8]) -> Vec<Out> + Send + 'static,
        emit: Emit,
        epoch: u64,
    ) -> Result<bool, SessionError> {
        let transform = move |chunk: Chunk| match chunk {
            Chunk::Data(data) => transform(data),
            Chunk::Idle | Chunk::End => Vec::new(),
        };
        self.start_with_ticks(id, transform, None, emit, epoch)
    }

    /// `start`, with a transform that also hears when output is quiet and when it ends (`Chunk`). With
    /// `ticks`, while the transform says it holds something (`Ticks::wanted`), it gets `Chunk::Idle`
    /// every `Ticks::every`, except while the window is behind or the session is held (more output may
    /// be on its way). At the end of the output it gets `Chunk::End`, before the exit is sent. What it
    /// gives goes out like output, in order with it: reads, ticks and the end take turns.
    pub fn start_with_ticks(
        &self,
        id: &str,
        transform: impl FnMut(Chunk) -> Vec<Out> + Send + 'static,
        ticks: Option<Ticks>,
        emit: Emit,
        epoch: u64,
    ) -> Result<bool, SessionError> {
        let (reader, child, killer, owner, exit_notice) = self.with_session(id, |s| {
            if s.pending_reader.is_some() && s.child.is_some() {
                (
                    s.pending_reader.take(),
                    s.child.take(),
                    s.killer.clone(),
                    s.owner.clone(),
                    s.exit_notice.take(),
                )
            } else {
                (None, None, s.killer.clone(), s.owner.clone(), None)
            }
        })?;
        let (Some(reader), Some(child)) = (reader, child) else {
            return Ok(false);
        };
        owner.attach(emit, epoch);
        crate::stall::watch(id.to_string(), &owner);
        let reader = Box::new(Paced {
            reader,
            flow: owner.flow().clone(),
        });
        let state = Arc::new(TickState {
            transform: Mutex::new(Box::new(transform)),
            reading: AtomicBool::new(true),
            wake: Mutex::new(()),
            woken: Condvar::new(),
            wanted: ticks.as_ref().map(|t| t.wanted.clone()),
        });
        if let Some(ticks) = ticks {
            let (state, owner) = (state.clone(), owner.clone());
            std::thread::spawn(move || tick_loop(&state, &owner, ticks.every));
        }
        let reads = Ended {
            state: state.clone(),
            owner: owner.clone(),
        };
        let capture_id = id.to_string();
        let prompts = self.entry(id)?.prompts.clone();
        let on_data = move |data: &[u8]| {
            crate::pty_capture::output(&capture_id, data);
            prompts.output(data);
            reads.read(data)
        };
        // Its exit may be held: the owner stays reachable (`ended`) until the exit is sent.
        let (sessions, ended) = (self.sessions.clone(), self.ended.clone());
        let teardown_id = id.to_string();
        let flow = owner.flow().clone();
        let teardown = move || {
            // The rest of the output is read whatever the window's pace: a
            // pseudo console can wait, closing, for its output to be read.
            flow.end();
            crate::pty_capture::end(&teardown_id);
            let entry = {
                let mut sessions = lock(&sessions);
                let entry = sessions.remove(&teardown_id);
                if let Some(e) = &entry {
                    lock(&ended).insert(teardown_id.clone(), e.owner.clone());
                }
                entry
            };
            // Closes the pseudo console, unless a command still uses the
            // session: then as that command is done with it.
            drop(entry);
        };
        let (ended, exit_id) = (self.ended.clone(), id.to_string());
        let on_exit = move |code: Option<u32>| {
            if let Some(notice) = exit_notice {
                notice.send(code.map(i64::from));
            }
            if owner.send(Out::Exit(code)) {
                lock(&ended).remove(&exit_id);
            }
        };
        pty::watch(child, killer, reader, on_data, teardown, on_exit);
        Ok(true)
    }

    /// Window `label`, which adopted the session, takes its output through
    /// `emit` (its channel, `epoch`) from now on, starting with what was held
    /// (and the exit): sent there in order, before any output after it. False
    /// (and nothing sent) if the session is not that window's, or is still
    /// moving. An error if there is no such session, or it ended and its exit was sent.
    pub fn flush(
        &self,
        id: &str,
        label: &str,
        emit: Emit,
        epoch: u64,
    ) -> Result<bool, SessionError> {
        let owner = self
            .owner_of(id)
            .ok_or_else(|| SessionError::NotFound(id.to_string()))?;
        if !owner.may_flush(label) {
            return Ok(false);
        }
        owner.attach(emit, epoch);
        if owner.flush() {
            lock(&self.ended).remove(id);
        }
        Ok(true)
    }

    /// The window has parsed `bytes` more of the session's output sent
    /// through its channel `epoch`; reading resumes once it has caught up.
    pub fn ack(&self, id: &str, epoch: u64, bytes: usize) {
        if let Some(owner) = self.owner_of(id) {
            owner.ack(epoch, bytes);
        }
    }

    /// Ends a session: stops its child if still running, and closes its pseudo
    /// console. If its child already exited with its exit held (moving), that
    /// is forgotten too.
    /// Returns at once; the kill's grace period (POSIX) runs on its own thread.
    pub fn close(&self, id: &str) {
        close_in(&self.sessions, id);
        // Ended with its exit held: nothing is left to take.
        lock(&self.ended).remove(id);
    }

    /// Marks a session as on its way to another window (torn off): closing
    /// or reloading its window leaves it running until a window adopts it.
    /// `target` is the window opened for it, when known: that window closing
    /// or reloading before it adopts the session ends it. So does no window
    /// adopting it within `claim_within` (counted from the latest release).
    /// Its output (and exit) is held from now until the adopting window takes
    /// it (`flush`).
    pub fn release(
        &self,
        id: &str,
        target: Option<&str>,
        claim_within: std::time::Duration,
    ) -> Result<(), SessionError> {
        let owner = self
            .owner_of(id)
            .ok_or_else(|| SessionError::NotFound(id.to_string()))?;
        let release = {
            let mut state = owner.lock();
            state.moving = true;
            state.target = target.map(str::to_string);
            state.releases += 1;
            state.releases
        };
        owner.hold();
        let (sessions, ended) = (self.sessions.clone(), self.ended.clone());
        let id = id.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(claim_within);
            let unclaimed = {
                let state = owner.lock();
                state.moving && state.releases == release
            };
            if unclaimed {
                crate::applog::warn(&format!(
                    "session {id}: torn off and not adopted within {claim_within:?}; ended"
                ));
                close_in(&sessions, &id);
                lock(&ended).remove(&id);
            }
        });
        Ok(())
    }

    /// Ends the sessions on their way to window `label`, which closed or
    /// reloaded before adopting them. Their ids.
    pub fn close_moving_to(&self, label: &str) -> Vec<String> {
        self.close_where(|owner| owner.moving_to(label))
    }

    /// Makes `label` the session's window, where its output now goes (what
    /// was held while it moved, once that window takes it: `flush`).
    pub fn adopt(&self, id: &str, label: &str) -> Result<(), SessionError> {
        let owner = self
            .owner_of(id)
            .ok_or_else(|| SessionError::NotFound(id.to_string()))?;
        owner.adopt(label);
        Ok(())
    }

    /// Ends the sessions of window `label` (closed, or its page reloaded),
    /// except ones on their way to another window. Their ids.
    pub fn close_owned_by(&self, label: &str) -> Vec<String> {
        self.close_where(|owner| owner.ended_with(label))
    }

    fn close_where(&self, ends: impl Fn(&Owner) -> bool) -> Vec<String> {
        let ids: Vec<String> = lock(&self.sessions)
            .iter()
            .filter(|(_, e)| ends(&e.owner))
            .map(|(id, _)| id.clone())
            .collect();
        for id in &ids {
            self.close(id);
        }
        // Ended ones whose exit was held for the same window go too.
        lock(&self.ended).retain(|_, owner| !ends(owner));
        ids
    }

    /// Why each of window `label`'s panes is busy (pane_idle.rs), by session id: empty when every one is
    /// idle at its shell's prompt with nothing running, and its window may be recycled.
    pub fn busy_in(&self, label: &str) -> Vec<(String, String)> {
        let entries: Vec<(String, Arc<Entry>)> = lock(&self.sessions)
            .iter()
            .filter(|(_, e)| {
                let (owner, moving) = e.owner.describe();
                owner.as_deref() == Some(label) && !moving
            })
            .map(|(id, e)| (id.clone(), e.clone()))
            .collect();
        entries
            .into_iter()
            .filter_map(|(id, e)| {
                let (pid, known_children, _leader) = lock(&e.pty).shell();
                let Some(pid) = pid else {
                    return Some((id, "its shell's process is not known".into()));
                };
                let seen = crate::pane_idle::Seen {
                    at_prompt: e.prompts.at_prompt(),
                    // The Flatpak's host shell's come from the host (flatpak.rs).
                    children: known_children.unwrap_or_else(|| crate::pane_idle::children(pid)),
                    #[cfg(unix)]
                    foreground_not_the_shell: _leader.is_some_and(|l| l as u32 != pid),
                    #[cfg(not(unix))]
                    foreground_not_the_shell: false,
                };
                crate::pane_idle::busy_because(&seen).map(|why| (id, why))
            })
            .collect()
    }

    /// Each live session's id, its window and whether it is moving (the self-test reads it).
    pub fn owners(&self) -> Vec<(String, Option<String>, bool)> {
        lock(&self.sessions)
            .iter()
            .map(|(id, e)| {
                let (label, moving) = e.owner.describe();
                (id.clone(), label, moving)
            })
            .collect()
    }

    /// The ids of the live sessions (the dev harness's `app.redirectionGuard` reads each one's shell).
    #[cfg(any(test, all(feature = "dev-harness", windows)))]
    pub fn ids(&self) -> Vec<String> {
        lock(&self.sessions).keys().cloned().collect()
    }

    /// Ends every session, waiting for the kills (and their grace periods,
    /// together rather than one after another).
    pub fn kill_all(&self) {
        let drained: Vec<Arc<Entry>> = lock(&self.sessions).drain().map(|(_, e)| e).collect();
        let kills: Vec<_> = drained
            .into_iter()
            .map(|e| std::thread::spawn(move || end(e)))
            .collect();
        for kill in kills {
            if kill.join().is_err() {
                crate::applog::warn("a session's end panicked while every session was ended");
            }
        }
    }
}

/// Removes a session from the map; the caller drops it after the lock is
/// released, since closing a pseudo console can wait on its host.
fn take(sessions: &Entries, id: &str) -> Option<Arc<Entry>> {
    lock(sessions).remove(id)
}

/// `SessionManager::close` on the map itself. The session ends on its own
/// thread (see `end`), so this returns at once.
fn close_in(sessions: &Entries, id: &str) {
    if let Some(entry) = take(sessions, id) {
        std::thread::spawn(move || end(entry));
    }
}

/// Ends a session taken from the map: its child first (reaped here if no
/// waiter thread owns it), then its pseudo console, as the session drops.
fn end(entry: Arc<Entry>) {
    // On POSIX the child's output is read to its end, whatever the window's pace or whether anyone
    // started reading it: on macOS a child cannot finish exiting while its terminal holds unread
    // output (see `discard_output`).
    #[cfg(unix)]
    entry.owner.flow().end();
    let (child, killer) = {
        let mut session = lock(&entry.pty);
        #[cfg(unix)]
        if let Some(reader) = session.pending_reader.take() {
            discard_output(reader, session.master.as_raw_fd(), session.killer.clone());
        }
        (session.child.take(), session.killer.clone())
    };
    match child {
        Some(child) => killer.kill_unwatched(child),
        None => killer.kill(),
    }
    drop(entry);
}

/// Reads and drops a session's output nobody started reading, until its child is reaped (or the
/// child's side closes). On macOS a child cannot finish exiting while its terminal holds output not
/// yet read (the echo of input it was sent, say): the kernel waits for a session leader's terminal
/// to drain as it exits, so the child would stay half-exited and its reap would wait for ever.
/// Reaped, the reader goes: a background job of the session's that still holds the terminal is hung
/// up as the session closes, as before. `master` (the pseudo terminal, which the reader shares) is
/// made non-blocking so the read can stop then; without it the read ends only with the terminal.
#[cfg(unix)]
fn discard_output(
    mut reader: Box<dyn std::io::Read + Send>,
    master: Option<std::os::unix::io::RawFd>,
    killer: crate::pty::Killer,
) {
    // SAFETY: fcntl(2) on the pseudo terminal's descriptor, which `master` keeps open for the call;
    // plain integers in and out.
    let polled = master.is_some_and(|fd| unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        flags >= 0 && libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) == 0
    });
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(n) if n > 0 => {}
                Err(e) if polled && e.kind() == std::io::ErrorKind::WouldBlock => {
                    if killer.reaped() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                _ => break,
            }
        }
    });
}

/// Tests that spawn shells run one at a time, so the console host a test
/// spawned is the one it finds.
#[cfg(test)]
pub(crate) static SPAWN_SERIAL: Mutex<()> = Mutex::new(());

/// A child's exit is seen, with its code, soon after it happens; the pseudo
/// console is closed then, so the reader ends and the console host goes.
#[cfg(test)]
mod exit_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use super::SPAWN_SERIAL as SERIAL;
    use crate::pty::test_commands::script;

    /// What reached a window, and which.
    type Sent = Arc<Mutex<Vec<(Option<String>, Out)>>>;

    /// Sets its flag when dropped, which the read loop does when it ends.
    struct DropFlag(Box<dyn Read + Send>, Arc<AtomicBool>);
    impl Read for DropFlag {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.0.read(buf)
        }
    }
    impl Drop for DropFlag {
        fn drop(&mut self) {
            self.1.store(true, Ordering::SeqCst);
        }
    }

    struct Started {
        manager: SessionManager,
        out: Arc<Mutex<Vec<u8>>>,
        exits: mpsc::Receiver<Option<u32>>,
        reader_ended: Arc<AtomicBool>,
        host: Option<crate::conpty_host::HostProcess>,
        sent: Sent,
        /// The child's input, written straight (not through the manager).
        input: Arc<Mutex<Box<dyn Write + Send>>>,
    }

    fn start(text: &str) -> Started {
        let manager = SessionManager::new();
        let before = crate::conpty_host::child_hosts();
        let (mut session, reader) = pty::spawn(script(text), 24, 80).expect("spawn");
        let host = crate::conpty_host::new_host(&before, crate::conpty_host::child_hosts());
        let reader_ended = Arc::new(AtomicBool::new(false));
        session.pending_reader = Some(Box::new(DropFlag(reader, reader_ended.clone())));
        // ConPTY's host asks for the cursor position (DSR) and the device
        // attributes (DA1), and holds the child back for up to a second
        // until they are answered: answer them, as xterm does in the app.
        let input = Arc::new(Mutex::new(std::mem::replace(
            &mut session.writer,
            Box::new(std::io::sink()),
        )));
        let writer = input.clone();
        manager.insert("s".to_string(), session);
        let out = Arc::new(Mutex::new(Vec::new()));
        let out_data = out.clone();
        let (tx, exits) = mpsc::channel();
        let tx = Mutex::new(tx);
        let sent = Arc::new(Mutex::new(Vec::new()));
        let sent_to = sent.clone();
        let emit: Emit = Arc::new(move |out: Out| {
            if let Out::Exit(code) = out {
                let _ = tx.lock().unwrap().send(code);
            }
            sent_to.lock().unwrap().push((None, out));
        });
        let started = manager
            .start(
                "s",
                move |data| {
                    let asks = |q: &[u8]| data.windows(q.len()).any(|w| w == q);
                    let mut writer = writer.lock().unwrap();
                    if asks(b"\x1b[6n") {
                        let _ = writer.write_all(b"\x1b[1;1R");
                    }
                    if asks(b"\x1b[c") {
                        let _ = writer.write_all(b"\x1b[?1;2c");
                    }
                    let _ = writer.flush();
                    out_data.lock().unwrap().extend_from_slice(data);
                    vec![Out::Data(data.to_vec())]
                },
                emit,
                1,
            )
            .expect("start");
        assert!(started);
        Started {
            manager,
            out,
            exits,
            reader_ended,
            host,
            sent,
            input,
        }
    }

    /// The channel of window `label`: what it gets goes to `sent`, marked with it.
    fn to(sent: &Sent, label: &str) -> Emit {
        let (sent, label) = (sent.clone(), label.to_string());
        Arc::new(move |out: Out| sent.lock().unwrap().push((Some(label.clone()), out)))
    }

    fn until(what: &str, limit: Duration, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + limit;
        while !done() {
            assert!(Instant::now() < deadline, "{what} not within {limit:?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// A session closed before its output started lets go of its terminal once its child is
    /// reaped, though a background job of its own (another process group, ignoring the hangup)
    /// still holds the terminal: that job gets the hangup, as it did before output was drained.
    #[cfg(unix)]
    #[test]
    fn a_session_closed_before_its_output_started_lets_go_of_its_terminal() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let pid_file = std::env::temp_dir().join(format!("termpaper-bg-{}", std::process::id()));
        let _ = std::fs::remove_file(&pid_file);
        let manager = SessionManager::new();
        let (mut session, reader) = pty::spawn(
            script(&format!(
                "set -m; (trap '' HUP; exec sleep 30) & echo $! > '{}'; sleep 30",
                pid_file.display()
            )),
            24,
            80,
        )
        .expect("spawn");
        let reader_dropped = Arc::new(AtomicBool::new(false));
        session.pending_reader = Some(Box::new(DropFlag(reader, reader_dropped.clone())));
        manager.insert("s".to_string(), session);
        until("the background job", Duration::from_secs(5), || {
            std::fs::read_to_string(&pid_file).is_ok_and(|p| !p.trim().is_empty())
        });
        let job: libc::pid_t = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        manager.close("s");
        let dropped = (|| {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if reader_dropped.load(Ordering::SeqCst) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            false
        })();
        unsafe { libc::kill(job, libc::SIGKILL) };
        let _ = std::fs::remove_file(&pid_file);
        assert!(
            dropped,
            "the unstarted output's reader still held 3 s after the close"
        );
    }

    /// A session closed while its reading waits for the window (which acknowledges nothing more)
    /// still ends: on macOS its child cannot finish exiting until the output is read.
    #[test]
    fn a_session_closed_while_its_reading_waits_for_the_window_ends() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start(if cfg!(windows) {
            "for /L %i in () do @echo yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"
        } else {
            "yes"
        });
        until("reading to pause", Duration::from_secs(20), || {
            s.manager.owner_of("s").is_some_and(|o| o.flow().behind())
        });
        s.manager.close("s");
        s.exits
            .recv_timeout(Duration::from_secs(10))
            .expect("no exit within 10 s of the close");
    }

    #[test]
    fn output_and_exit_arrive_within_a_second() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("echo hello");
        let code = s
            .exits
            .recv_timeout(Duration::from_secs(1))
            .expect("no exit within 1 s");
        assert_eq!(code, Some(0));
        let text = String::from_utf8_lossy(&s.out.lock().unwrap()).to_string();
        assert!(text.contains("hello"), "output before the exit: {text:?}");
        // The session is gone with the child, and its reader with it.
        assert!(s.manager.with_session("s", |_| ()).is_err());
        until("reader end", Duration::from_secs(1), || {
            s.reader_ended.load(Ordering::SeqCst)
        });
        // The console host goes too (there is none on POSIX).
        #[cfg(windows)]
        assert!(s.host.is_some(), "found no console host for the spawn");
        if let Some(host) = &s.host {
            until("console host exit", Duration::from_secs(2), || {
                !crate::conpty_host::child_hosts()
                    .iter()
                    .any(|h| h.pid == host.pid)
            });
        }
    }

    /// A reply written to a reader in line mode comes back in the output (ConPTY renders cmd's
    /// echo of it as ^A1338;…^G, with cursor moves inside): the echo of exactly what was written
    /// is stripped, and the rest of the output stays.
    fn echo_round_trip(frame: &[u8]) {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(windows)]
        let s = start("set /p X=& echo got-it");
        #[cfg(not(windows))]
        let s = start("read X; echo got-it");
        let log = crate::echo_strip::EchoLog::shared();
        std::thread::sleep(Duration::from_millis(300));
        log.lock().unwrap().record_at(frame, Instant::now());
        let mut input = s.input.lock().unwrap();
        input.write_all(frame).unwrap();
        input.write_all(b"\r").unwrap();
        input.flush().unwrap();
        drop(input);
        let exited = s.exits.recv_timeout(Duration::from_secs(5));
        let raw = s.out.lock().unwrap().clone();
        assert!(
            exited.is_ok(),
            "no exit within 5 s: {:?}",
            String::from_utf8_lossy(&raw)
        );
        let shown = crate::echo_strip::EchoStripper::with_log(log).process(&raw);
        let raw_text = String::from_utf8_lossy(&raw).to_string();
        let shown_text = String::from_utf8_lossy(&shown).to_string();
        assert!(shown_text.contains("got-it"), "{shown_text:?}");
        assert!(
            !shown_text.contains("1338;"),
            "echo left in the output: {shown_text:?} (raw {raw_text:?})"
        );
    }

    #[test]
    fn the_echo_of_a_reply_written_to_a_line_mode_reader_is_stripped() {
        echo_round_trip(b"\x011338;mr;h=Ab1;r=24\x07");
    }

    #[test]
    fn the_echo_of_a_reply_longer_than_a_line_is_stripped() {
        let mut frame = b"\x011338;x;k=Ab1;i=0:".to_vec();
        frame.extend(std::iter::repeat_n(b'Q', 200));
        frame.push(0x07);
        echo_round_trip(&frame);
    }

    #[test]
    fn exit_code_is_reported() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("exit 3");
        assert_eq!(
            s.exits
                .recv_timeout(Duration::from_secs(1))
                .expect("no exit within 1 s"),
            Some(3)
        );
    }

    /// A tab torn off: its output, and its child's exit, wait for the window
    /// that takes it, and reach it in order, the exit last.
    #[test]
    fn an_exit_while_moving_reaches_the_window_that_takes_it_after_the_output() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(windows)]
        let s = start("ping -n 2 127.0.0.1 >nul & echo moved & exit 3");
        #[cfg(not(windows))]
        let s = start("sleep 1; echo moved; exit 3");
        s.manager
            .release("s", None, Duration::from_secs(60))
            .unwrap();
        until("child exit", Duration::from_secs(5), || {
            s.manager.with_session("s", |_| ()).is_err()
        });
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            !s.sent
                .lock()
                .unwrap()
                .iter()
                .any(|(_, o)| matches!(o, Out::Exit(_))),
            "the exit reached a window while the tab moved"
        );
        let before = s.sent.lock().unwrap().len();

        s.manager.adopt("s", "w2").unwrap();
        // Only the window that adopted it takes it.
        assert_eq!(s.manager.flush("s", "w3", to(&s.sent, "w3"), 2), Ok(false));
        assert_eq!(
            s.sent.lock().unwrap().len(),
            before,
            "flushed to another window"
        );
        assert_eq!(s.manager.flush("s", "w2", to(&s.sent, "w2"), 2), Ok(true));
        {
            let sent = s.sent.lock().unwrap();
            let flushed = &sent[before..];
            let text: Vec<u8> = flushed
                .iter()
                .filter_map(|(_, o)| {
                    if let Out::Data(d) = o {
                        Some(d.clone())
                    } else {
                        None
                    }
                })
                .flatten()
                .collect();
            let text = String::from_utf8_lossy(&text).to_string();
            assert!(text.contains("moved"), "output while moving: {text:?}");
            assert_eq!(
                flushed.last().map(|(_, o)| o.clone()),
                Some(Out::Exit(Some(3)))
            );
            assert!(flushed.iter().all(|(l, _)| l.as_deref() == Some("w2")));
        }
        // Taken: gone for good, and flushed once.
        assert!(
            s.manager.flush("s", "w2", to(&s.sent, "w2"), 2).is_err(),
            "flushed twice"
        );
    }

    /// A pane closed (or a tab that failed to open) whose session's exit was
    /// held: nothing of it is kept.
    #[test]
    fn closing_a_session_whose_exit_is_held_forgets_it() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(windows)]
        let s = start("ping -n 2 127.0.0.1 >nul & exit 3");
        #[cfg(not(windows))]
        let s = start("sleep 1; exit 3");
        s.manager
            .release("s", None, Duration::from_secs(60))
            .unwrap();
        until("child exit", Duration::from_secs(5), || {
            s.manager.with_session("s", |_| ()).is_err()
        });
        std::thread::sleep(Duration::from_millis(300));
        s.manager.adopt("s", "w2").unwrap();
        s.manager.close("s");
        assert!(
            s.manager.flush("s", "w2", to(&s.sent, "w2"), 2).is_err(),
            "a closed session flushed"
        );
    }

    #[test]
    fn close_after_exit_is_harmless() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("exit 0");
        assert_eq!(
            s.exits
                .recv_timeout(Duration::from_secs(1))
                .expect("no exit within 1 s"),
            Some(0)
        );
        s.manager.close("s");
        s.manager.close("s");
        assert!(
            s.exits.recv_timeout(Duration::from_millis(200)).is_err(),
            "a second exit"
        );
    }

    #[test]
    fn close_ends_a_running_child_and_exit_follows_once() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(windows)]
        let s = start("ping -n 30 127.0.0.1 >nul");
        #[cfg(not(windows))]
        let s = start("sleep 30");
        assert!(
            s.exits.recv_timeout(Duration::from_millis(300)).is_err(),
            "exited early"
        );
        s.manager.close("s");
        s.exits
            .recv_timeout(Duration::from_secs(1))
            .expect("no exit within 1 s of close");
        s.manager.close("s");
        assert!(
            s.exits.recv_timeout(Duration::from_millis(200)).is_err(),
            "a second exit"
        );
        until("reader end", Duration::from_secs(1), || {
            s.reader_ended.load(Ordering::SeqCst)
        });
    }

    /// The child is ended before its pseudo console closes, every time: its
    /// exit is the kill's (TerminateProcess, code 1), not the console's going.
    #[cfg(windows)]
    #[test]
    fn close_ends_the_child_before_its_console() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        for _ in 0..3 {
            let s = start("ping -n 30 127.0.0.1 >nul");
            std::thread::sleep(Duration::from_millis(200));
            s.manager.close("s");
            assert_eq!(
                s.exits
                    .recv_timeout(Duration::from_secs(2))
                    .expect("no exit"),
                Some(1)
            );
        }
    }

    /// Hangup is ignored, so close falls back to SIGKILL after the grace.
    #[cfg(unix)]
    #[test]
    fn close_ends_a_child_that_ignores_hangup() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("trap '' HUP; sleep 30");
        assert!(
            s.exits.recv_timeout(Duration::from_millis(300)).is_err(),
            "exited early"
        );
        s.manager.close("s");
        s.exits
            .recv_timeout(Duration::from_secs(1))
            .expect("no exit within 1 s of close");
    }

    #[cfg(unix)]
    #[test]
    fn kill_all_ends_a_child_that_ignores_hangup() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let s = start("trap '' HUP; sleep 30");
        assert!(
            s.exits.recv_timeout(Duration::from_millis(300)).is_err(),
            "exited early"
        );
        s.manager.kill_all();
        s.exits
            .recv_timeout(Duration::from_secs(1))
            .expect("no exit within 1 s of kill_all");
    }

    /// Once the waiter has reaped the child its pid may be reused: no signal.
    #[cfg(unix)]
    #[test]
    fn a_reaped_child_is_not_signaled() {
        use portable_pty::ChildKiller;
        let mut other = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("sleep");
        let killer = pty::Killer::new(other.clone_killer(), Some(other.id()));
        killer.mark_reaped();
        killer.kill();
        std::thread::sleep(Duration::from_millis(400));
        let alive = other.try_wait().unwrap().is_none();
        let _ = other.kill();
        let _ = other.wait();
        assert!(alive, "a reaped pid was signaled");
    }
}

/// A session belongs to the window showing it: closing or reloading that
/// window ends it, unless it is on its way to another window (torn off).
#[cfg(test)]
mod owner_tests {
    use super::*;
    use crate::pty::test_commands::long_running;
    use std::time::{Duration, Instant};

    /// Longer than any test: no unclaimed session ends meanwhile.
    const LONG: Duration = Duration::from_secs(60);

    fn serial() -> std::sync::MutexGuard<'static, ()> {
        SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn add(manager: &SessionManager, id: &str, window: &str) {
        let (mut session, reader) = pty::spawn(long_running(), 24, 80).expect("spawn");
        session.pending_reader = Some(reader);
        session.owner = Owner::new(window);
        manager.insert(id.to_string(), session);
    }

    fn has(manager: &SessionManager, id: &str) -> bool {
        manager.with_session(id, |_| ()).is_ok()
    }

    fn sorted(mut ids: Vec<String>) -> Vec<String> {
        ids.sort();
        ids
    }

    #[test]
    fn a_closed_window_ends_its_sessions_but_not_one_on_its_way_elsewhere() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        add(&m, "b", "w2");
        add(&m, "c", "w1");
        m.release("c", None, LONG).unwrap();

        assert_eq!(sorted(m.close_owned_by("w1")), vec!["a"]);
        assert!(!has(&m, "a"));
        assert!(has(&m, "b"));
        assert!(has(&m, "c"), "a torn-off session went with its old window");

        m.adopt("c", "w2").unwrap();
        assert!(m.close_owned_by("w1").is_empty());
        assert_eq!(sorted(m.close_owned_by("w2")), vec!["b", "c"]);
        assert!(m.ids().is_empty());
        m.kill_all();
    }

    /// No waiter owns a child whose output never started: closing it reaps it
    /// at once (no zombie, no full grace for one that went on SIGHUP).
    #[cfg(unix)]
    #[test]
    fn a_never_started_child_is_reaped_when_closed() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        let pid = m
            .with_session("a", |s| s.child.as_ref().unwrap().process_id().unwrap())
            .unwrap() as libc::pid_t;
        m.close("a");
        let deadline = Instant::now() + Duration::from_millis(150);
        // A zombie still answers signal 0; a reaped pid does not.
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(
                Instant::now() < deadline,
                "child {pid} not reaped within 150 ms of close"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn adopting_or_releasing_a_session_that_is_gone_fails() {
        let m = SessionManager::new();
        assert!(m.adopt("gone", "w1").is_err());
        assert!(m.release("gone", None, LONG).is_err());
    }

    #[test]
    fn output_follows_the_session_to_the_window_that_adopts_it() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        // The output callback holds the owner from when output started.
        let owner = m.with_session("a", |s| s.owner.clone()).unwrap();
        assert_eq!(owner.label().as_deref(), Some("w1"));
        m.release("a", None, LONG).unwrap();
        m.adopt("a", "w2").unwrap();
        assert_eq!(owner.label().as_deref(), Some("w2"));
        m.kill_all();
    }

    /// A big paste to a child that never reads its input (audit: 8 MiB took
    /// 9.9 s, and every other session's input and resizes waited for it).
    #[test]
    fn input_to_a_child_that_does_not_read_holds_up_nothing_else() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "stuck", "w1");
        add(&m, "b", "w1");
        let t = Instant::now();
        assert_eq!(
            m.write("stuck", &vec![b'x'; 8 << 20]).map(|p| p.accepted),
            Ok(8 << 20)
        );
        assert!(
            t.elapsed() < Duration::from_millis(500),
            "the paste took {:?}",
            t.elapsed()
        );
        std::thread::sleep(Duration::from_millis(100));
        let t = Instant::now();
        assert_eq!(m.write("b", b" ").map(|p| p.accepted), Ok(1));
        m.resize(
            "b",
            1,
            portable_pty::PtySize {
                rows: 30,
                cols: 100,
                pixel_width: 0,
                pixel_height: 0,
            },
        )
        .unwrap();
        m.resize(
            "stuck",
            1,
            portable_pty::PtySize {
                rows: 30,
                cols: 100,
                pixel_width: 0,
                pixel_height: 0,
            },
        )
        .unwrap();
        assert!(
            t.elapsed() < Duration::from_millis(200),
            "other input waited {:?}",
            t.elapsed()
        );
        let p = m.input_progress("stuck").unwrap();
        assert!(p.done < p.accepted, "all of it written at once: {p:?}");
        // Esc in the pane's progress strip: the rest goes.
        assert!(m.cancel_input("stuck").unwrap() > 0);
        assert!(m.input_progress("stuck").unwrap().done + (64 << 10) >= 8 << 20);
        m.kill_all();
        assert!(
            m.write("stuck", b"x").is_err(),
            "a write to an ended session"
        );
    }

    /// A child that never read its input and is gone: the session's input
    /// thread, blocked writing to it, goes with the session.
    #[test]
    fn the_input_thread_goes_with_its_session_though_its_child_read_nothing() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        let input = m.entry("a").unwrap().input.clone();
        m.write("a", &vec![b'x'; 1 << 20]).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(!input.stopped(), "the child read it all");
        m.close("a");
        let deadline = Instant::now() + Duration::from_secs(3);
        while !input.stopped() {
            assert!(
                Instant::now() < deadline,
                "the input thread stayed, blocked on a gone child"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// The same when the child exits by itself, its output read (the session
    /// ends with it): before, the write held the sessions' lock and the
    /// session's end waited for it, for ever.
    #[test]
    fn the_input_thread_goes_with_a_child_that_exits_without_reading() {
        let _serial = serial();
        let m = SessionManager::new();
        let (mut session, reader) = pty::spawn(
            crate::pty::test_commands::either("ping -n 2 127.0.0.1 >nul", "sleep 1"),
            24,
            80,
        )
        .expect("spawn");
        session.pending_reader = Some(reader);
        m.insert("a".into(), session);
        let input = m.entry("a").unwrap().input.clone();
        let (tx, exited) = std::sync::mpsc::channel();
        let tx = Mutex::new(tx);
        m.start(
            "a",
            |d| vec![Out::Data(d.to_vec())],
            Arc::new(move |o: Out| {
                if matches!(o, Out::Exit(_)) {
                    let _ = tx.lock().unwrap().send(());
                }
            }),
            1,
        )
        .unwrap();
        m.write("a", &vec![b'x'; 8 << 20]).unwrap();
        exited
            .recv_timeout(Duration::from_secs(10))
            .expect("no exit");
        let deadline = Instant::now() + Duration::from_secs(3);
        while !input.stopped() {
            assert!(
                Instant::now() < deadline,
                "the input thread stayed, blocked on a gone child"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Resizes may arrive out of order (async commands): an older one is ignored.
    #[test]
    fn a_resize_older_than_the_last_applied_is_ignored() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        let size = |cols| portable_pty::PtySize {
            rows: 24,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        };
        m.resize("a", 2, size(100)).unwrap();
        m.resize("a", 1, size(90)).unwrap();
        assert_eq!(
            m.with_session("a", |s| s.master.get_size().unwrap().cols)
                .unwrap(),
            100
        );
        m.resize("a", 3, size(110)).unwrap();
        assert_eq!(
            m.with_session("a", |s| s.master.get_size().unwrap().cols)
                .unwrap(),
            110
        );
        m.kill_all();
    }

    #[test]
    fn ids_lists_the_live_sessions() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        add(&m, "b", "w1");
        assert_eq!(sorted(m.ids()), vec!["a", "b"]);
        m.close("a");
        assert_eq!(m.ids(), vec!["b"]);
        m.kill_all();
    }

    fn until_gone(m: &SessionManager, id: &str, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if !has(m, id) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    #[test]
    fn a_torn_off_session_no_window_claims_ends() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        m.release("a", None, Duration::from_millis(100)).unwrap();
        assert!(
            until_gone(&m, "a", Duration::from_secs(2)),
            "an unclaimed session still runs"
        );
        m.kill_all();
    }

    #[test]
    fn a_torn_off_session_claimed_in_time_stays() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        m.release("a", None, Duration::from_millis(100)).unwrap();
        m.adopt("a", "w2").unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(has(&m, "a"));
        m.kill_all();
    }

    #[test]
    fn releasing_again_restarts_the_wait() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        m.release("a", None, Duration::from_millis(100)).unwrap();
        // The tab was not dropped on a window: a new one opens for it.
        m.release("a", Some("w2"), LONG).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(has(&m, "a"));
        m.kill_all();
    }

    #[test]
    fn a_torn_off_session_ends_with_the_window_it_was_going_to() {
        let _serial = serial();
        let m = SessionManager::new();
        add(&m, "a", "w1");
        add(&m, "b", "w1");
        add(&m, "c", "w2");
        m.release("a", Some("w2"), LONG).unwrap();
        m.release("b", Some("w3"), LONG).unwrap();
        // The new window closed, crashed or reloaded before adopting it.
        assert_eq!(m.close_moving_to("w2"), vec!["a"]);
        assert!(has(&m, "b"));
        assert!(has(&m, "c"), "w2's own sessions are close_owned_by's");
        m.adopt("b", "w3").unwrap();
        assert!(
            m.close_moving_to("w3").is_empty(),
            "adopted: no longer moving"
        );
        m.kill_all();
    }

    #[test]
    fn a_session_waits_longer_for_a_window_opened_for_it() {
        // Dropped on no window yet: a window takes it at once, or none will.
        assert_eq!(claim_within(None), Duration::from_secs(10));
        // A new window may load slowly; its closing or reloading ends the session anyway.
        assert_eq!(claim_within(Some("w2")), Duration::from_secs(120));
    }

    #[test]
    fn a_window_reloads_from_its_second_ready_on() {
        let ready = ReadyWindows::default();
        assert!(!ready.reloaded("w1"));
        assert!(ready.reloaded("w1"));
        assert!(!ready.reloaded("w2"));
        ready.forget("w1");
        assert!(!ready.reloaded("w1"));
    }
}

/// A moving session's output waits, bounded, for the window that takes it.
#[cfg(test)]
mod hold_tests {
    use super::*;

    type Got = Arc<Mutex<Vec<(Option<String>, Out)>>>;

    /// The channel of window `label`: what it gets goes to `got`, marked with it.
    fn channel(got: &Got, label: &str) -> Emit {
        let (got, label) = (got.clone(), label.to_string());
        Arc::new(move |o: Out| got.lock().unwrap().push((Some(label.clone()), o)))
    }

    /// An owner of window `label` whose output is collected.
    fn collect(label: &str) -> (Owner, Got) {
        let got: Got = Arc::new(Mutex::new(Vec::new()));
        let owner = Owner::new(label);
        owner.attach(channel(&got, label), 1);
        (owner, got)
    }

    fn data(bytes: &[u8]) -> Out {
        Out::Data(bytes.to_vec())
    }

    /// What reached a window, past the hold's mark (see the test of the mark).
    fn outs(got: &Got) -> Vec<Out> {
        got.lock()
            .unwrap()
            .iter()
            .map(|(_, o)| o.clone())
            .filter(|o| *o != Out::Held)
            .collect()
    }

    #[test]
    fn output_goes_straight_to_the_window_unless_held() {
        let (owner, got) = collect("w1");
        assert!(owner.send(data(b"a")));
        assert_eq!(
            *got.lock().unwrap(),
            vec![(Some("w1".to_string()), data(b"a"))]
        );
    }

    #[test]
    fn held_output_is_flushed_in_order_before_live_output() {
        let (owner, got) = collect("w1");
        owner.hold();
        assert!(!owner.send(data(b"a")));
        assert!(!owner.send(data(b"b")));
        assert!(outs(&got).is_empty());
        owner.adopt("w2");
        owner.attach(channel(&got, "w2"), 2);
        assert!(!owner.flush(), "no exit was held");
        assert!(owner.send(data(b"c")));
        assert!(got
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, o)| *o != Out::Held)
            .all(|(l, _)| l.as_deref() == Some("w2")));
        assert_eq!(
            outs(&got),
            vec![data(b"ab"), data(b"c")],
            "a held run goes as one message"
        );
    }

    /// The old window learns, in order, where its output stops: everything
    /// sent before the hold arrives before the mark, everything after is held.
    #[test]
    fn holding_marks_the_end_of_the_old_window_s_output_after_all_sent_before() {
        let (owner, got) = collect("w1");
        owner.send(data(b"a"));
        owner.send(data(b"b"));
        owner.hold();
        owner.send(data(b"c"));
        // Released again (a window opened for the tab): no second mark.
        owner.hold();
        assert_eq!(
            *got.lock().unwrap(),
            vec![
                (Some("w1".to_string()), data(b"a")),
                (Some("w1".to_string()), data(b"b")),
                (Some("w1".to_string()), Out::Held),
            ]
        );
        owner.adopt("w2");
        owner.attach(channel(&got, "w2"), 2);
        owner.flush();
        assert_eq!(
            got.lock().unwrap().last(),
            Some(&(Some("w2".to_string()), data(b"c")))
        );
    }

    /// RFC 6.6: a new foreground process group reaches the pane before the
    /// program's first output, moving or not.
    #[test]
    fn a_foreground_change_is_held_and_flushed_in_its_place() {
        let (owner, got) = collect("w1");
        owner.hold();
        owner.send(data(b"$ "));
        owner.send(Out::Foreground(42, false));
        owner.send(data(b"\x1b]1338;sc\x07"));
        assert!(
            outs(&got).is_empty(),
            "a foreground change overtook the hold"
        );
        owner.adopt("w2");
        owner.flush();
        assert_eq!(
            outs(&got),
            vec![
                data(b"$ "),
                Out::Foreground(42, false),
                data(b"\x1b]1338;sc\x07")
            ]
        );
    }

    #[test]
    fn an_exit_while_held_comes_after_the_flushed_output() {
        let (owner, got) = collect("w1");
        owner.hold();
        owner.send(data(b"bye"));
        assert!(!owner.send(Out::Exit(Some(0))));
        assert!(outs(&got).is_empty());
        assert!(owner.flush(), "the exit was delivered");
        assert_eq!(outs(&got), vec![data(b"bye"), Out::Exit(Some(0))]);
    }

    #[test]
    fn held_output_is_bounded_dropping_the_oldest_with_a_marker() {
        let (owner, got) = collect("w1");
        owner.hold();
        let chunk = 8192;
        let chunks = HOLD_LIMIT / chunk + 50;
        for i in 0..chunks {
            owner.send(Out::Data(vec![(i % 251) as u8; chunk]));
        }
        owner.send(Out::Exit(None));
        owner.flush();
        let got = outs(&got);
        let Out::Data(marker) = &got[0] else {
            panic!("no marker first")
        };
        let marker = String::from_utf8_lossy(marker).to_string();
        assert!(
            marker.contains(&format!("{} bytes", 50 * chunk)),
            "{marker}"
        );
        let kept: usize = got[1..]
            .iter()
            .map(|o| if let Out::Data(d) = o { d.len() } else { 0 })
            .sum();
        assert!(kept <= HOLD_LIMIT, "{kept} bytes kept");
        assert_eq!(kept, (chunks - 50) * chunk);
        // The newest output is kept, and the exit is never dropped.
        let Out::Data(newest) = &got[got.len() - 2] else {
            panic!("no output before the exit")
        };
        assert!(newest.ends_with(&vec![((chunks - 1) % 251) as u8; chunk]));
        assert_eq!(got.last(), Some(&Out::Exit(None)));
        // Held output goes in messages of HELD_MESSAGE_LIMIT at most, not one a read.
        // (one more where the oldest was cut).
        assert!(
            got.len() - 2 <= HOLD_LIMIT.div_ceil(HELD_MESSAGE_LIMIT) + 1,
            "{} messages",
            got.len() - 2
        );
        // The new channel counts what it was sent, the marker too.
        assert_eq!(owner.flow().unacked(), kept + marker.len());
    }
}

/// A session's output pacing (see `flow`) follows it to the window that takes it.
#[cfg(test)]
mod flow_tests {
    use super::*;

    type Got = Arc<Mutex<Vec<Out>>>;

    fn collect() -> (Owner, Got) {
        let got: Got = Arc::new(Mutex::new(Vec::new()));
        let to = got.clone();
        let owner = Owner::new("w1");
        owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 1);
        (owner, got)
    }

    fn sent(got: &Got) -> usize {
        got.lock()
            .unwrap()
            .iter()
            .map(|o| if let Out::Data(d) = o { d.len() } else { 0 })
            .sum()
    }

    fn bytes(got: &Got) -> Vec<u8> {
        got.lock()
            .unwrap()
            .iter()
            .flat_map(|o| {
                if let Out::Data(d) = o {
                    d.clone()
                } else {
                    Vec::new()
                }
            })
            .collect()
    }

    /// A page that crashed (checkpoint.rs): the one that comes back is given its checkpoint's buffer and
    /// then, from the session, everything after the checkpoint: what the crashed page was sent and may
    /// never have shown, and what came while no page read it, in order, nothing twice.
    #[test]
    fn a_crashed_page_s_successor_gets_the_output_since_its_checkpoint() {
        let (owner, got) = collect();
        owner.send(Out::Data(b"abc".to_vec()));
        owner.send(Out::Data(b"def".to_vec()));
        // The page had parsed four bytes of its channel when it serialized its buffer.
        let at = owner.offset_of(1, 4).unwrap();
        assert_eq!(at, 4);
        owner.checkpointed(at);
        owner.send(Out::Data(b"gh".to_vec()));
        owner.hold();
        owner.send(Out::Data(b"ij".to_vec()));
        assert_eq!(owner.rewind(at), 0);
        let got2: Got = Arc::new(Mutex::new(Vec::new()));
        let to = got2.clone();
        owner.adopt("w1");
        owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 2);
        owner.flush();
        assert_eq!(bytes(&got2), b"efghij");
        assert_eq!(bytes(&got), b"abcdefgh");
        // Its channel's place counts from what it was given: a checkpoint there is still exact.
        assert_eq!(owner.offset_of(2, 6), Some(14));
        assert_eq!(owner.offset_of(9, 0), None, "a channel never attached");
        assert_eq!(owner.offset_of(2, 7), None, "more parsed than was sent");
    }

    /// Past `TAIL_LIMIT` the oldest output kept goes, and the replay says how much is missing.
    #[test]
    fn a_replay_past_what_was_kept_says_what_was_lost() {
        let (owner, got) = collect();
        owner.checkpointed(0);
        for _ in 0..5 {
            owner.send(Out::Data(vec![b'x'; 1 << 20]));
            owner.flow().ack(1, 1 << 20);
        }
        let _ = got;
        owner.hold();
        let lost = owner.rewind(0);
        assert_eq!(lost, (5 << 20) - TAIL_LIMIT as u64);
        let got2: Got = Arc::new(Mutex::new(Vec::new()));
        let to = got2.clone();
        owner.adopt("w1");
        owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 2);
        owner.flush();
        let replay = bytes(&got2);
        let marker = format!("[{lost} bytes of output lost while the page came back]");
        assert!(String::from_utf8_lossy(&replay[..80]).contains(&marker));
        assert_eq!(replay.iter().filter(|b| **b == b'x').count(), TAIL_LIMIT);
    }

    /// Output past `TAIL_ASK` since the last checkpoint asks the window for another, once; a
    /// checkpoint lets it ask again.
    #[test]
    fn a_growing_tail_asks_for_a_checkpoint_once() {
        let (owner, got) = collect();
        let asks = |got: &Got| {
            got.lock()
                .unwrap()
                .iter()
                .filter(|o| **o == Out::Checkpoint)
                .count()
        };
        owner.send(Out::Data(vec![0; TAIL_ASK as usize - 1]));
        owner.flow().ack(1, TAIL_ASK as usize - 1);
        assert_eq!(asks(&got), 0);
        owner.send(Out::Data(vec![0; 10]));
        owner.flow().ack(1, 10);
        owner.send(Out::Data(vec![0; 10]));
        assert_eq!(asks(&got), 1);
        owner.flow().ack(1, 10);
        let at = owner.offset_of(1, TAIL_ASK + 19).unwrap();
        owner.checkpointed(at);
        owner.send(Out::Data(vec![0; TAIL_ASK as usize]));
        assert_eq!(asks(&got), 2);
    }

    /// Output held while a tab moves counts too; the window that takes the
    /// session starts afresh with its own channel: what the old window never
    /// acknowledged is forgotten, and its late acknowledgments are ignored.
    #[test]
    fn a_new_window_s_channel_starts_with_what_was_held() {
        let (owner, got) = collect();
        owner.send(Out::Data(vec![1; 1000]));
        owner.hold();
        owner.send(Out::Data(vec![2; 300]));
        assert_eq!(owner.flow().unacked(), 1300);
        let got2: Got = Arc::new(Mutex::new(Vec::new()));
        let to = got2.clone();
        owner.adopt("w2");
        owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 2);
        assert_eq!(owner.flow().unacked(), 300, "only what is held counts");
        owner.flush();
        assert_eq!(*got2.lock().unwrap(), vec![Out::Data(vec![2; 300])]);
        owner.flow().ack(1, 1000);
        assert_eq!(
            owner.flow().unacked(),
            300,
            "an old window's acknowledgment counted"
        );
        owner.flow().ack(2, 300);
        assert_eq!(owner.flow().unacked(), 0);
        assert_eq!(sent(&got), 1000);
    }

    /// With `MESSAGE_HIGH_WATER` messages unacknowledged, output is kept, in order, and goes as one
    /// message once the window has acknowledged a whole one (on Windows a message is a post to the main
    /// thread's queue, which a flood of small reads filled: see `flow`).
    #[test]
    fn past_the_message_watermark_output_goes_as_one_message_at_the_next_ack() {
        use crate::flow::MESSAGE_HIGH_WATER;
        let (owner, got) = collect();
        for _ in 0..MESSAGE_HIGH_WATER {
            owner.send(Out::Data(vec![1; 10]));
        }
        owner.send(Out::Data(vec![2; 10]));
        owner.send(Out::Data(vec![3; 10]));
        assert_eq!(got.lock().unwrap().len(), MESSAGE_HIGH_WATER, "kept");
        assert_eq!(owner.flow().unacked(), 10 * (MESSAGE_HIGH_WATER + 2));
        owner.ack(1, 9);
        assert_eq!(
            got.lock().unwrap().len(),
            MESSAGE_HIGH_WATER,
            "no whole message acknowledged"
        );
        owner.ack(1, 1);
        let got = got.lock().unwrap();
        assert_eq!(got.len(), MESSAGE_HIGH_WATER + 1);
        assert_eq!(
            got.last(),
            Some(&Out::Data([vec![2; 10], vec![3; 10]].concat()))
        );
    }

    /// Kept output goes before any other message (the exit, the hold's mark), so the order holds.
    #[test]
    fn kept_output_goes_before_the_exit_and_the_hold() {
        use crate::flow::MESSAGE_HIGH_WATER;
        for last in [Out::Exit(Some(0)), Out::Held] {
            let (owner, got) = collect();
            for _ in 0..MESSAGE_HIGH_WATER + 1 {
                owner.send(Out::Data(vec![1; 10]));
            }
            if last == Out::Held {
                owner.hold();
            } else {
                owner.send(last.clone());
            }
            let got = got.lock().unwrap();
            assert_eq!(got[MESSAGE_HIGH_WATER], Out::Data(vec![1; 10]));
            assert_eq!(got[MESSAGE_HIGH_WATER + 1], last);
        }
    }

    /// The bytes a window is sent: output raw, one copy, nothing more.
    #[test]
    fn output_goes_to_the_window_as_raw_bytes() {
        use tauri::ipc::InvokeResponseBody;
        assert!(
            matches!(pty::channel_message(Out::Data(b"hi".to_vec())), InvokeResponseBody::Raw(d) if d == b"hi")
        );
        let json = |out| match pty::channel_message(out) {
            InvokeResponseBody::Json(j) => serde_json::from_str::<serde_json::Value>(&j).unwrap(),
            other => panic!("not JSON: {other:?}"),
        };
        assert_eq!(json(Out::Held), serde_json::json!({ "held": true }));
        assert_eq!(json(Out::Exit(Some(3))), serde_json::json!({ "exit": 3 }));
        assert_eq!(json(Out::Exit(None)), serde_json::json!({ "exit": null }));
        assert_eq!(
            json(Out::Foreground(7, true)),
            serde_json::json!({ "foreground": 7, "shell": true })
        );
    }
}

/// A thread that panics holding one of the sessions' locks (poisoning it)
/// does not take every later command down with it.
#[cfg(test)]
mod poison_tests {
    use super::*;
    use std::time::Duration;

    fn poison<T: Send + Sync + 'static>(what: Arc<T>, lock: impl FnOnce(&T) + Send + 'static) {
        let _ = std::thread::spawn(move || {
            lock(&what);
        })
        .join();
    }

    #[test]
    fn the_sessions_go_on_after_a_panic_holding_their_locks() {
        let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let m = Arc::new(SessionManager::new());
        let (mut session, reader) =
            pty::spawn(crate::pty::test_commands::long_running(), 24, 80).expect("spawn");
        session.pending_reader = Some(reader);
        session.owner = Owner::new("w1");
        m.insert("a".into(), session);
        let owner = m.with_session("a", |s| s.owner.clone()).unwrap();

        poison(m.clone(), |m| {
            let _sessions = m.sessions.lock();
            let _ended = m.ended.lock();
            panic!("poisoning the session maps");
        });
        poison(m.clone(), |m| {
            let entry = m
                .sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get("a")
                .cloned()
                .unwrap();
            let _pty = entry.pty.lock();
            panic!("poisoning a session");
        });
        poison(Arc::new(owner.clone()), |o| {
            let _state = o.0.state.lock();
            panic!("poisoning an owner");
        });
        assert!(m.sessions.is_poisoned() && m.ended.is_poisoned() && owner.0.state.is_poisoned());

        assert_eq!(m.ids(), vec!["a".to_string()]);
        assert_eq!(m.write("a", b"x").map(|p| p.accepted), Ok(1));
        assert!(m
            .resize(
                "a",
                1,
                portable_pty::PtySize {
                    rows: 30,
                    cols: 90,
                    pixel_width: 0,
                    pixel_height: 0
                }
            )
            .is_ok());
        m.release("a", None, Duration::from_secs(60)).unwrap();
        m.adopt("a", "w2").unwrap();
        assert!(!owner.send(Out::Data(b"held".to_vec())));
        m.ack("a", 0, 1);
        assert!(m.close_owned_by("w1").is_empty());
        assert_eq!(m.close_owned_by("w2"), vec!["a".to_string()]);
        assert!(m.ids().is_empty());
        m.kill_all();
    }

    /// A transform for the tick tests: holds a trailing `^` of each read (as the echo stripper does with a
    /// reply remembered), says so through `wanted`, and gives it back at an idle tick only after `ticks`
    /// of them, and always at the end of the output.
    fn holding_caret(
        wanted: Arc<std::sync::atomic::AtomicBool>,
        ticks: usize,
        log: Arc<Mutex<Vec<&'static str>>>,
    ) -> impl FnMut(Chunk) -> Vec<Out> + Send + 'static {
        let mut held: Vec<u8> = Vec::new();
        let mut seen = 0;
        move |chunk| {
            let out = match chunk {
                Chunk::Data(d) => {
                    // What is held goes out with more output; a read with ^ keeps the rest from its last ^.
                    let mut d = [std::mem::take(&mut held).as_slice(), d].concat();
                    if let Some(at) = d.iter().rposition(|&b| b == b'^') {
                        held = d.split_off(at);
                    }
                    vec![Out::Data(d)]
                }
                Chunk::Idle => {
                    log.lock().unwrap().push("idle");
                    seen += 1;
                    if !held.is_empty() && seen >= ticks {
                        vec![Out::Data(std::mem::take(&mut held))]
                    } else {
                        Vec::new()
                    }
                }
                Chunk::End => {
                    log.lock().unwrap().push("end");
                    if held.is_empty() {
                        Vec::new()
                    } else {
                        vec![Out::Data(std::mem::take(&mut held))]
                    }
                }
            };
            wanted.store(!held.is_empty(), std::sync::atomic::Ordering::SeqCst);
            out
        }
    }

    /// A ticking session, what it sent and what its transform logged.
    type Ticking = (
        SessionManager,
        Arc<Mutex<Vec<Out>>>,
        Arc<Mutex<Vec<&'static str>>>,
    );

    fn tick_session(cmd: portable_pty::CommandBuilder, ticks: usize) -> Ticking {
        let m = SessionManager::new();
        let (mut session, reader) = pty::spawn(cmd, 24, 80).expect("spawn");
        session.pending_reader = Some(reader);
        m.insert("t".into(), session);
        let got = Arc::new(Mutex::new(Vec::<Out>::new()));
        let sink = got.clone();
        let emit: Emit = Arc::new(move |out: Out| sink.lock().unwrap().push(out));
        let wanted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let log = Arc::new(Mutex::new(Vec::new()));
        let transform = holding_caret(wanted.clone(), ticks, log.clone());
        let ticks = Ticks {
            every: Duration::from_millis(20),
            wanted,
        };
        assert!(m
            .start_with_ticks("t", transform, Some(ticks), emit, 1)
            .unwrap());
        (m, got, log)
    }

    fn data_of(outs: &[Out]) -> String {
        outs.iter()
            .filter_map(|o| {
                if let Out::Data(d) = o {
                    Some(String::from_utf8_lossy(d).to_string())
                } else {
                    None
                }
            })
            .collect()
    }

    /// While the transform holds something, it gets idle ticks, and what it gives goes out like output;
    /// while it holds nothing, it gets none.
    #[test]
    fn a_held_byte_gets_idle_ticks_and_nothing_else_does() {
        let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(windows)]
        let (m, got, log) = tick_session(
            crate::pty::test_commands::script("<nul set /p \"=hi ^\"& ping -n 30 127.0.0.1 >nul"),
            3,
        );
        #[cfg(not(windows))]
        let (m, got, log) = tick_session(
            crate::pty::test_commands::script("printf 'hi ^'; sleep 30"),
            3,
        );
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !data_of(&got.lock().unwrap()).contains('^') {
            assert!(
                std::time::Instant::now() < deadline,
                "the held ^ never came: {:?}",
                data_of(&got.lock().unwrap())
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        let ticks = log.lock().unwrap().len();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(
            log.lock().unwrap().len(),
            ticks,
            "idle ticks went on with nothing held"
        );
        m.kill_all();
    }

    /// Output that ends while a byte is held: the end gives it back, before the exit, and no idle tick
    /// sends anything after the exit.
    #[test]
    fn a_held_byte_goes_out_before_the_exit_and_nothing_after() {
        let _serial = SPAWN_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(windows)]
        let (_m, got, log) = tick_session(
            crate::pty::test_commands::script("<nul set /p \"=hi ^\""),
            usize::MAX,
        );
        #[cfg(not(windows))]
        let (_m, got, log) = tick_session(
            crate::pty::test_commands::script("printf 'hi ^'"),
            usize::MAX,
        );
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !got
            .lock()
            .unwrap()
            .iter()
            .any(|o| matches!(o, Out::Exit(_)))
        {
            assert!(std::time::Instant::now() < deadline, "no exit within 5 s");
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(200));
        let outs = got.lock().unwrap().clone();
        let exit = outs.iter().position(|o| matches!(o, Out::Exit(_))).unwrap();
        assert_eq!(
            exit,
            outs.len() - 1,
            "output after the exit: {:?}",
            &outs[exit..]
        );
        assert!(
            data_of(&outs).contains('^'),
            "the held ^ was lost: {:?}",
            data_of(&outs)
        );
        assert_eq!(log.lock().unwrap().last(), Some(&"end"));
    }
}
