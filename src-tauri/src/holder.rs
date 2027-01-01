//! Windows' side of a restart that keeps the shells (restart.rs): the holder.
//!
//! Windows has no exec, so the old run starts a holder for the restart alone: a copy of this program
//! (`%LOCALAPPDATA%\<identifier>\holder\<hash>\termpaper.exe`, never the install folder an update
//! replaces) run as `termpaper --hold`. The old run duplicates into it every handle each session is
//! (its pseudo console's signal pipe, reference and host, its input and output pipes, its shell's
//! process, and the job objects the consoles are in: conpty.rs `job`) and writes it the hand-over on its
//! standard input (`start`). It never closes a pseudo console on its way out: the holder's copies keep
//! each console and its host alive. The holder reads
//! every output pipe while no app runs (a shell writing more than the pipe holds would block), and
//! leaves a note in the user's own folder (`restart\hold.json`: its process id).
//!
//! The next run, at its start (`take`), finds the note, asks the holder for what it holds (a named
//! event), and the holder stops reading, writes what it read and the hand-over (its own handle numbers)
//! to the same folder, and says so (another event). The next run duplicates each handle out of the
//! holder into itself, says it has them (a third event), and the holder exits. If no run comes within
//! `WAIT`, the holder starts the app itself (as the old run was started), and if none comes within
//! `WAIT` again, it lets everything go: the consoles close and their shells end.

use std::ffi::OsStr;
use std::io::{BufRead, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;

use crate::restart::{HandOver, Handles, MovedSession};

/// The argument that makes this program the holder.
pub const ARG: &str = "--hold";

/// How long the holder waits for a run to take what it holds, before starting one, and again after.
pub const WAIT: Duration = Duration::from_secs(60);

/// The most output the holder keeps of one session; past it it stops reading that session (its shell
/// then waits, as it would for a slow pane).
const HOLD_CAP: usize = 64 << 20;

use crate::platform::win::{
    CancelSynchronousIo, CloseHandle, CreateEventW, DuplicateHandle, GetCurrentProcess,
    GetCurrentThread, Handle, OpenEventW, OpenProcess, Owned, QueryFullProcessImageNameW, SetEvent,
    WaitForSingleObject, DUPLICATE_SAME_ACCESS, EVENT_MODIFY_STATE, PROCESS_DUP_HANDLE,
    PROCESS_QUERY_LIMITED_INFORMATION, SYNCHRONIZE, WAIT_OBJECT_0,
};

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

/// The user's own folder for a restart's note and hand-over.
fn folder() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())?;
    Some(local.join(crate::IDENTIFIER).join("restart"))
}

/// The named event `what` of holder `pid`, in this session's namespace.
fn event_name(what: &str, pid: u32) -> String {
    format!("Local\\termpaper-{}-hold-{what}-{pid}", crate::IDENTIFIER)
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Note {
    pid: u32,
}

/// The holder's program: this one, copied by its content (as conpty.rs `files` copies ConPTY's).
fn holder_exe() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute());
    let Some(root) = local.map(|l| l.join(crate::IDENTIFIER).join("holder")) else {
        return Err(std::io::Error::other("no LOCALAPPDATA"));
    };
    let bytes = std::fs::read(&exe)?;
    let dir = root.join(format!("{:016x}", crate::conpty::files::fnv(&[&bytes])));
    std::fs::create_dir_all(&dir)?;
    let target = dir.join("termpaper.exe");
    if !std::fs::read(&target).is_ok_and(|have| have == bytes) {
        let temp = dir.join(format!("termpaper.exe.{}.part", std::process::id()));
        std::fs::write(&temp, &bytes)?;
        if let Err(e) = std::fs::rename(&temp, &target) {
            let _ = std::fs::remove_file(&temp);
            if !std::fs::read(&target).is_ok_and(|have| have == bytes) {
                return Err(e);
            }
        }
    }
    // Older holders no run uses: gone (a running one cannot be deleted, and stays).
    if let Ok(entries) = std::fs::read_dir(&root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path != dir && std::fs::remove_file(path.join("termpaper.exe")).is_ok() {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }
    Ok(target)
}

fn duplicate(from: Handle, h: u64, to: Handle) -> Option<u64> {
    let mut out: Handle = 0;
    // SAFETY: `from` and `to` are process handles (pseudo or with PROCESS_DUP_HANDLE); a bad `h`
    // fails the call rather than touching memory, and `out` is written only on success.
    let ok =
        unsafe { DuplicateHandle(from, h as Handle, to, &mut out, 0, 0, DUPLICATE_SAME_ACCESS) };
    (ok != 0).then_some(out as u64)
}

/// Each handle of `h` duplicated from process `from` into process `to`: None if one cannot be.
fn duplicate_all(h: &Handles, from: Handle, to: Handle) -> Option<Handles> {
    let wanted = [h.signal, h.reference, h.host, h.output, h.input, h.process];
    let mut copies = [None; 6];
    for (copy, v) in copies.iter_mut().zip(wanted) {
        let Some(v) = v else { continue };
        match duplicate(from, v, to) {
            Some(c) => *copy = Some(c),
            None => {
                // The copies already made would stay open in `to` with nothing naming them.
                copies.iter().flatten().for_each(|&c| close_in(to, c));
                return None;
            }
        }
    }
    let [signal, reference, host, output, input, process] = copies;
    Some(Handles {
        signal,
        reference,
        host,
        output,
        input,
        process,
        ..Handles::default()
    })
}

/// Closes handle `h` of process `process` (one this process duplicated into it).
fn close_in(process: Handle, h: u64) {
    const DUPLICATE_CLOSE_SOURCE: u32 = 1;
    // SAFETY: `process` is a live process handle with PROCESS_DUP_HANDLE (or this process); with
    // DUPLICATE_CLOSE_SOURCE and no target, the call only closes `h` there and writes nothing.
    let ok = unsafe {
        DuplicateHandle(
            process,
            h as Handle,
            0,
            std::ptr::null_mut(),
            0,
            0,
            DUPLICATE_CLOSE_SOURCE,
        )
    };
    if ok == 0 {
        crate::applog::warn(&format!(
            "restart: a handle could not be closed: {}",
            std::io::Error::last_os_error()
        ));
    }
}

/// The old run's side: a holder started, given every session's handles and the hand-over, and ready.
/// `start_now`: it starts the app itself once this process has gone (a restart no installer makes).
pub fn start(mut hand: HandOver, start_now: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let exe = holder_exe().map_err(|e| format!("the holder could not be put in place: {e}"))?;
    let mut child = std::process::Command::new(&exe)
        .arg(ARG)
        .arg(std::process::id().to_string())
        .arg(if start_now { "start" } else { "wait" })
        // The dev harness's variables (none in other builds): the run the holder starts connects to the
        // same harness, as a restart in place's does (restart.rs). The holder itself never reads them.
        .envs(crate::dev_harness::environment())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("the holder could not start: {e}"))?;
    // SAFETY: returns a pseudo handle; no arguments, nothing to close.
    let me = unsafe { GetCurrentProcess() };
    let holder = child.as_raw_handle() as Handle;
    for moved in &mut hand.sessions {
        if let Some(h) = moved.handles.take() {
            moved.handles = duplicate_all(&h, me, holder);
            if moved.handles.is_none() {
                crate::applog::warn(&format!(
                    "restart: session {}'s handles could not go to the holder",
                    moved.id
                ));
            }
        }
    }
    // The consoles' jobs (conpty.rs `job`): while the holder has a copy, this run's going ends nothing.
    hand.jobs = crate::conpty::job::all()
        .into_iter()
        .filter_map(|job| duplicate(me, job as usize as u64, holder))
        .collect();
    let text = serde_json::to_string(&hand).map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    stdin
        .write_all(text.as_bytes())
        .and_then(|_| stdin.write_all(b"\n"))
        .map_err(|e| format!("the holder could not be told: {e}"))?;
    drop(stdin);
    // It says it is ready once it has the hand-over and is reading.
    let mut said = String::new();
    let mut stdout = std::io::BufReader::new(child.stdout.take().ok_or("no stdout")?);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = stdout.read_line(&mut said);
        let _ = tx.send(said);
    });
    match rx.recv_timeout(Duration::from_secs(10)) {
        Ok(line) if line.trim() == "ready" => {
            crate::applog::info(&format!(
                "restart: the holder (process {}) has the shells",
                child.id()
            ));
            Ok(())
        }
        other => Err(format!("the holder did not say it was ready: {other:?}")),
    }
}

/// A session's output, read by the holder while no app runs.
struct Reading {
    data: Arc<Mutex<Vec<u8>>>,
    stop: Arc<std::sync::atomic::AtomicBool>,
    thread: Arc<Mutex<Option<OwnedHandle>>>,
    join: std::thread::JoinHandle<()>,
}

fn read_session(output: u64) -> Reading {
    let data = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let thread: Arc<Mutex<Option<OwnedHandle>>> = Arc::default();
    let (d, s, t) = (data.clone(), stop.clone(), thread.clone());
    // A copy of the pipe: the hand-over still names the holder's own.
    // SAFETY: returns a pseudo handle; no arguments, nothing to close.
    let me = unsafe { GetCurrentProcess() };
    let copy = duplicate(me, output, me);
    let join = std::thread::spawn(move || {
        let mut h: Handle = 0;
        // SAFETY: the pseudo handles are valid for the call; h is written only on success, and a real
        // handle then, owned by nothing else. Without it the read can only end by its pipe closing.
        let ok = unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                GetCurrentThread(),
                GetCurrentProcess(),
                &mut h,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            )
        };
        if ok != 0 && h != 0 {
            *t.lock().unwrap_or_else(crate::applog::recovered) =
                Some(unsafe { OwnedHandle::from_raw_handle(h as RawHandle) });
        }
        let Some(copy) = copy else { return };
        // SAFETY: `copy` is a fresh duplicate made above for this thread alone.
        let mut pipe =
            std::fs::File::from(unsafe { OwnedHandle::from_raw_handle(copy as RawHandle) });
        let mut buf = vec![0u8; 64 << 10];
        while !s.load(std::sync::atomic::Ordering::SeqCst) {
            if d.lock().unwrap_or_else(crate::applog::recovered).len() >= HOLD_CAP {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            match pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => d
                    .lock()
                    .unwrap_or_else(crate::applog::recovered)
                    .extend_from_slice(&buf[..n]),
            }
        }
    });
    Reading {
        data,
        stop,
        thread,
        join,
    }
}

impl Reading {
    /// Stops reading (a read under way broken off: its bytes stay in the pipe), and what was read.
    fn finish(self) -> Vec<u8> {
        self.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        // Cancelled again and again: a read begun after a cancel (or before the thread's handle
        // was stored) would otherwise block. Bounded: a reader that never stops is left behind.
        for _ in 0..1000 {
            if self.join.is_finished() {
                break;
            }
            if let Some(t) = self
                .thread
                .lock()
                .unwrap_or_else(crate::applog::recovered)
                .as_ref()
            {
                // SAFETY: `t` is a live thread handle owned by `self.thread`, held under its lock.
                unsafe { CancelSynchronousIo(t.as_raw_handle() as Handle) };
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if self.join.is_finished() {
            if self.join.join().is_err() {
                crate::applog::warn("restart: a session's reader panicked");
            }
        } else {
            crate::applog::warn(
                "restart: a session's reader did not stop; its read is left behind",
            );
        }
        std::mem::take(&mut *self.data.lock().unwrap_or_else(crate::applog::recovered))
    }
}

/// `termpaper --hold OLD_PID start|wait`: the holder. Its exit status.
pub fn run(args: &[std::ffi::OsString]) -> Option<i32> {
    if args.get(1).map(|a| a.as_os_str()) != Some(OsStr::new(ARG)) {
        return None;
    }
    let old: u32 = args
        .get(2)
        .and_then(|a| a.to_str())
        .and_then(|a| a.parse().ok())
        .unwrap_or(0);
    let start_now = args.get(3).is_some_and(|a| a == "start");
    let mut line = String::new();
    if std::io::stdin().lock().read_line(&mut line).is_err() {
        return Some(2);
    }
    let Ok(mut hand) = serde_json::from_str::<HandOver>(&line) else {
        return Some(2);
    };
    let me = std::process::id();
    let Some(folder) = folder() else {
        return Some(2);
    };
    let _ = std::fs::create_dir_all(&folder);
    // SAFETY (the three events): the names are NUL-terminated wide strings alive for each call; a
    // null attribute pointer is allowed. The handles live until this process exits.
    let give = unsafe {
        CreateEventW(
            std::ptr::null(),
            1,
            0,
            wide(&event_name("give", me)).as_ptr(),
        )
    };
    let given = unsafe {
        CreateEventW(
            std::ptr::null(),
            1,
            0,
            wide(&event_name("given", me)).as_ptr(),
        )
    };
    let taken = unsafe {
        CreateEventW(
            std::ptr::null(),
            1,
            0,
            wide(&event_name("taken", me)).as_ptr(),
        )
    };
    if give == 0 || given == 0 || taken == 0 {
        return Some(2);
    }
    let readings: Vec<Option<Reading>> = hand
        .sessions
        .iter()
        .map(|m| m.handles.as_ref().and_then(|h| h.output).map(read_session))
        .collect();
    let note = serde_json::to_string(&Note { pid: me }).unwrap_or_default();
    if crate::config::write_atomic(&folder.join("hold.json"), &note).is_err() {
        return Some(2);
    }
    println!("ready");
    let _ = std::io::stdout().flush();

    let start_app = |hand: &HandOver| {
        if let Some(r) = &hand.relaunch {
            if let Err(e) = std::process::Command::new(&r.exe).args(&r.args).spawn() {
                crate::applog::error(&format!("restart: the app could not be started again: {e}"));
            }
        }
    };
    let ms = |d: Duration| d.as_millis() as u32;
    if start_now && old != 0 {
        // The old run goes first: started while it runs, the new one would hand itself to it.
        // SAFETY: plain FFI on a process id; the handle is closed below once waited on.
        let process = unsafe { OpenProcess(SYNCHRONIZE, 0, old) };
        if process != 0 {
            unsafe {
                WaitForSingleObject(process, ms(Duration::from_secs(30)));
                CloseHandle(process);
            }
        }
        start_app(&hand);
    }
    // SAFETY (the waits and SetEvent below): the events were created above and stay open.
    let mut asked = unsafe { WaitForSingleObject(give, ms(WAIT)) } == WAIT_OBJECT_0;
    if !asked {
        if !start_now {
            start_app(&hand);
        }
        asked = unsafe { WaitForSingleObject(give, ms(WAIT)) } == WAIT_OBJECT_0;
    }
    if !asked {
        let _ = std::fs::remove_file(folder.join("hold.json"));
        // Everything goes with this process: the consoles close, their shells end.
        return Some(1);
    }
    for (moved, reading) in hand.sessions.iter_mut().zip(readings) {
        if let Some(reading) = reading {
            let more = reading.finish();
            if !more.is_empty() {
                let b64 = base64::engine::general_purpose::STANDARD;
                let mut held = b64.decode(&moved.held).unwrap_or_default();
                held.extend_from_slice(&more);
                moved.held = b64.encode(held);
            }
        }
    }
    let text = serde_json::to_string(&hand).unwrap_or_default();
    let hand_path = folder.join(format!("hand-{me}.json"));
    if crate::config::write_atomic(&hand_path, &text).is_err() {
        return Some(2);
    }
    unsafe { SetEvent(given) };
    // Until the run has its copies of every handle: these go as this process exits.
    unsafe { WaitForSingleObject(taken, ms(Duration::from_secs(60))) };
    let _ = std::fs::remove_file(&hand_path);
    Some(0)
}

/// The path of process `process`'s program.
fn image_of(process: Handle) -> Option<PathBuf> {
    let mut buf = [0u16; 1024];
    let mut size = buf.len() as u32;
    // SAFETY: `buf` holds `size` u16s; the call writes at most that many and sets `size` to the length.
    let ok = unsafe { QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut size) };
    use std::os::windows::ffi::OsStringExt;
    (ok != 0).then(|| PathBuf::from(std::ffi::OsString::from_wide(&buf[..size as usize])))
}

/// The next run's side, at its start: what a holder holds, if one waits (its note in the user's
/// folder, and its process running from the holder's folder), every handle duplicated into this process.
pub fn take() -> Option<HandOver> {
    let folder = folder()?;
    let note_path = folder.join("hold.json");
    let note: Note = serde_json::from_str(&std::fs::read_to_string(&note_path).ok()?).ok()?;
    let _ = std::fs::remove_file(&note_path);
    // SAFETY: plain FFI on a process id; the handle is closed by `Owned`.
    let holder = unsafe {
        OpenProcess(
            PROCESS_DUP_HANDLE | SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            note.pid,
        )
    };
    if holder == 0 {
        return None;
    }
    // SAFETY: `holder` was opened here and is closed nowhere else.
    let _holder = unsafe { Owned::from_raw(holder) };
    // A holder, not another process that has its id now.
    let ours = image_of(holder).is_some_and(|p| {
        let root = folder.parent().map(|f| f.join("holder"));
        root.is_some_and(|r| p.starts_with(&r))
    });
    if !ours || unsafe { WaitForSingleObject(holder, 0) } == WAIT_OBJECT_0 {
        return None;
    }
    // SAFETY: the name is a NUL-terminated wide string alive for the call; every event opened is
    // closed by `Owned`, and `holder` stays open until this function returns.
    let open = |what: &str| unsafe {
        OpenEventW(
            EVENT_MODIFY_STATE | SYNCHRONIZE,
            0,
            wide(&event_name(what, note.pid)).as_ptr(),
        )
    };
    let (give, given, taken) = (open("give"), open("given"), open("taken"));
    if give == 0 || given == 0 || taken == 0 {
        return None;
    }
    // SAFETY: the three events were opened here and are closed nowhere else.
    let _events = unsafe {
        (
            Owned::from_raw(give),
            Owned::from_raw(given),
            Owned::from_raw(taken),
        )
    };
    unsafe { SetEvent(give) };
    if unsafe { WaitForSingleObject(given, 10_000) } != WAIT_OBJECT_0 {
        crate::applog::warn("restart: the holder did not give what it holds");
        return None;
    }
    let hand_path = folder.join(format!("hand-{}.json", note.pid));
    let text = std::fs::read_to_string(&hand_path).ok();
    let _ = std::fs::remove_file(&hand_path);
    let mut hand: HandOver = serde_json::from_str(&text?).ok()?;
    // SAFETY (this and the calls below): a pseudo handle needs no closing; `taken` is an event this
    // function opened and still holds.
    let me = unsafe { GetCurrentProcess() };
    for moved in &mut hand.sessions {
        if let Some(h) = moved.handles.take() {
            moved.handles = duplicate_all(&h, holder, me);
            if moved.handles.is_none() {
                crate::applog::warn(&format!(
                    "restart: session {}'s handles could not be taken from the holder",
                    moved.id
                ));
            }
        }
    }
    for job in std::mem::take(&mut hand.jobs) {
        match duplicate(holder, job, me) {
            // SAFETY: duplicated into this process just now; owned here alone.
            Some(copy) => crate::conpty::job::keep(unsafe {
                OwnedHandle::from_raw_handle(copy as usize as RawHandle)
            }),
            None => crate::applog::warn(
                "restart: a job of the consoles could not be taken from the holder",
            ),
        }
    }
    unsafe { SetEvent(taken) };
    crate::applog::info(&format!(
        "restart: took what the holder (process {}) held",
        note.pid
    ));
    Some(hand)
}

/// A session made again from its handles, now this process's.
pub fn make_session(moved: &MovedSession) -> Option<crate::pty::PtySession> {
    use portable_pty::{ChildKiller, MasterPty, PtySize};
    let h = moved.handles.as_ref()?;
    // SAFETY: `take` duplicated each of these into this process, and nothing else owns them. All six
    // are owned before any is found missing, so a session given up closes every one it had.
    let own = |v: Option<u64>| {
        v.map(|v| unsafe { OwnedHandle::from_raw_handle(v as usize as RawHandle) })
    };
    let owned = [h.signal, h.reference, h.host, h.output, h.input, h.process].map(own);
    let [signal, reference, host, output, input, process] = owned;
    let (signal, host) = (signal?, host?);
    let (output, input, process) = (output?, input?, process?);
    let size = PtySize {
        rows: moved.rows,
        cols: moved.cols,
        pixel_width: 0,
        pixel_height: 0,
    };
    let process = crate::conpty::Process::adopt(process);
    let console = crate::conpty::Console::adopt(
        crate::conpty::ConsoleHandles {
            signal,
            reference,
            host,
        },
        output,
        input,
        size,
        process.clone(),
    );
    let master = crate::conpty::Master(console.clone());
    let reader = master.try_clone_reader().ok()?;
    let writer = master.take_writer().ok()?;
    let pid = portable_pty::Child::process_id(&process);
    Some(crate::pty::PtySession {
        writer,
        pending_reader: Some(reader),
        console: Some(console),
        master: Box::new(master),
        killer: crate::pty::Killer::new(process.clone_killer(), pid),
        child: Some(Box::new(process)),
        owner: crate::session::Owner::default(),
        resized: 0,
        host: None,
        exit_notice: None,
        history_token: None,
        host_pane: None,
    })
}
