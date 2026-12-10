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
mod exit_tests;

/// A session belongs to the window showing it: closing or reloading that
/// window ends it, unless it is on its way to another window (torn off).
#[cfg(test)]
mod owner_tests;

/// A moving session's output waits, bounded, for the window that takes it.
#[cfg(test)]
mod hold_tests;

/// A session's output pacing (see `flow`) follows it to the window that takes it.
#[cfg(test)]
mod flow_tests;

/// A thread that panics holding one of the sessions' locks (poisoning it)
/// does not take every later command down with it.
#[cfg(test)]
mod poison_tests;
