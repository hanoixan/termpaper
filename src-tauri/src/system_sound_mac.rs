//! The Mac's system sound for background pages (system_sound.rs): ScreenCaptureKit's audio of the main
//! display (macOS 13 and later), which needs the screen recording permission. Termpaper asks for it
//! (CGRequestScreenCaptureAccess: the system's prompt, the first time) when a page first listens with the
//! setting on and it is not given yet; until it is given nothing is captured and the pages hear silence.
//! The system asks on behalf of the app that started Termpaper's process (Termpaper itself, or in a
//! harness run, Termpaper Harness). The framework is loaded as it is first used, so
//! a Mac without it starts as ever. The stream's picture is 2 x 2 pixels once a second, and dropped.
//! Each stage is logged (`sound: ...` in Termpaper's log): the permission's preflight, the request for the
//! screen's content and the thread it went from, its answer (after how long, the error's domain and code),
//! an answer that came only after the wait ended, and the capture's start (`Ask` has the ways tried).

use crate::system_sound::Source;
use block2::RcBlock;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, ClassBuilder, NSObject, Sel};
use objc2::{msg_send, sel, ClassType, Encode, Encoding};
use std::ffi::{c_char, c_void, CStr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const RATE: u32 = 48_000;
/// SCStreamOutputType.
const SCREEN: isize = 0;
const AUDIO: isize = 1;
/// The most samples kept between reads (a second's).
const MOST: usize = RATE as usize;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// What the capture says when the permission is not given.
pub const NOT_ALLOWED: &str = "the screen recording permission is not given (System Settings, Privacy & Security, Screen & System Audio Recording)";

/// Whether the screen recording permission is given, asking nothing (the dev harness reads it).
#[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
pub fn allowed() -> Option<bool> {
    // SAFETY: CoreGraphics' preflight takes nothing and may be called from any thread.
    Some(unsafe { CGPreflightScreenCaptureAccess() })
}

#[link(name = "CoreMedia", kind = "framework")]
extern "C" {
    fn CMSampleBufferGetNumSamples(buffer: *const c_void) -> isize;
    fn CMSampleBufferGetDataBuffer(buffer: *const c_void) -> *const c_void;
    fn CMBlockBufferGetDataLength(block: *const c_void) -> usize;
    fn CMBlockBufferCopyDataBytes(
        block: *const c_void,
        offset: usize,
        length: usize,
        into: *mut c_void,
    ) -> i32;
}

#[repr(C)]
struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

// SAFETY: CMTime's C layout ({int64 value; int32 timescale; uint32 flags; int64 epoch}), matched by
// the
// #[repr(C)] struct above field for field.
unsafe impl Encode for CMTime {
    const ENCODING: Encoding = Encoding::Struct(
        "?",
        &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING],
    );
}

/// The samples heard and not yet read (one stream at a time).
static HEARD: Mutex<Vec<f32>> = Mutex::new(Vec::new());

/// An Objective-C object handed between threads (the completion handlers' queues and the capture's).
struct Sent(Retained<AnyObject>);
// SAFETY: it only ever holds an SCShareableContent, which ScreenCaptureKit documents as safe to use
// from
// any thread; it is moved, never shared.
unsafe impl Send for Sent {}

fn class(name: &CStr) -> Result<&'static AnyClass, String> {
    AnyClass::get(name).ok_or_else(|| format!("no {}", name.to_string_lossy()))
}

/// ScreenCaptureKit, loaded once.
fn framework() -> Result<(), String> {
    static LOADED: OnceLock<bool> = OnceLock::new();
    // SAFETY: the path is a NUL-terminated literal; the handle is kept for the process's life.
    let loaded = *LOADED.get_or_init(|| unsafe {
        !libc::dlopen(
            c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(),
            libc::RTLD_NOW,
        )
        .is_null()
    });
    if loaded && AnyClass::get(c"SCStreamConfiguration").is_some() {
        Ok(())
    } else {
        Err("ScreenCaptureKit's audio needs macOS 13 or later".into())
    }
}

/// An NSString's text ("" for none).
unsafe fn text_of(string: *mut AnyObject) -> String {
    if string.is_null() {
        return String::new();
    }
    let utf8: *const c_char = msg_send![string, UTF8String];
    if utf8.is_null() {
        String::new()
    } else {
        CStr::from_ptr(utf8).to_string_lossy().into_owned()
    }
}

/// An NSError as said: its description, then its domain and code.
fn describe(error: *mut AnyObject) -> String {
    if error.is_null() {
        return "no reason given".into();
    }
    // SAFETY: `error` is a non-null NSError, immutable and usable from any thread; the selectors
    // are
    // NSError's own.
    unsafe {
        let text = text_of(msg_send![error, localizedDescription]);
        let domain = text_of(msg_send![error, domain]);
        let code: isize = msg_send![error, code];
        let text = if text.is_empty() {
            "no reason given".to_string()
        } else {
            text
        };
        format!("{text} ({domain} {code})")
    }
}

/// The current thread as the log names it.
fn thread_name() -> String {
    let current = std::thread::current();
    // SAFETY: libSystem's pthread_main_np takes nothing.
    let main = unsafe { pthread_main_np() } != 0;
    format!(
        "{}{}",
        current.name().unwrap_or("unnamed"),
        if main { ", the main thread" } else { "" }
    )
}

fn log(message: &str) {
    crate::applog::info(&format!("sound: {message}"));
}

extern "C" {
    /// Whether the calling thread is the process's main thread (libSystem).
    fn pthread_main_np() -> i32;
    /// The main dispatch queue (libdispatch's `dispatch_get_main_queue()`), served by the main thread's
    /// run loop: Tauri's event loop.
    #[allow(non_upper_case_globals)]
    static _dispatch_main_q: u8;
    fn dispatch_async_f(
        queue: *const c_void,
        context: *mut c_void,
        work: extern "C" fn(*mut c_void),
    );
}

/// How the shareable content (the displays) is asked for. On macOS 26, asked plainly from the capture
/// thread, ScreenCaptureKit never called back (the request never reached replayd, by the system log);
/// these are the ways tried, in order, until one answers (TERMPAPER_SOUND_ASK, a comma-separated list of
/// their names, picks others): each logs where it was sent from, and when and how it was answered.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Ask {
    /// From the main thread (dispatched to the main queue), on-screen windows only, no desktop windows.
    MainOnScreen,
    /// From the main thread, the plain request.
    MainPlain,
    /// From the capture thread, on-screen windows only.
    ThreadOnScreen,
    /// From the capture thread, the plain request (how it was asked before).
    ThreadPlain,
}

impl Ask {
    const ALL: [Ask; 4] = [
        Ask::MainOnScreen,
        Ask::MainPlain,
        Ask::ThreadOnScreen,
        Ask::ThreadPlain,
    ];
    /// Tried by default: the likely fix first, then the request as it was.
    const DEFAULT: [Ask; 2] = [Ask::MainOnScreen, Ask::ThreadPlain];

    fn name(self) -> &'static str {
        match self {
            Ask::MainOnScreen => "main-onscreen",
            Ask::MainPlain => "main-plain",
            Ask::ThreadOnScreen => "thread-onscreen",
            Ask::ThreadPlain => "thread-plain",
        }
    }

    fn on_main(self) -> bool {
        matches!(self, Ask::MainOnScreen | Ask::MainPlain)
    }

    fn on_screen(self) -> bool {
        matches!(self, Ask::MainOnScreen | Ask::ThreadOnScreen)
    }

    /// The ways to try: TERMPAPER_SOUND_ASK's, or the default ones.
    fn chosen() -> Vec<Ask> {
        let picked: Vec<Ask> = std::env::var("TERMPAPER_SOUND_ASK")
            .unwrap_or_default()
            .split(',')
            .filter_map(|n| Ask::ALL.into_iter().find(|a| a.name() == n.trim()))
            .collect();
        if picked.is_empty() {
            Ask::DEFAULT.to_vec()
        } else {
            picked
        }
    }
}

/// How long one way of asking is waited for.
const ASK_WAIT: Duration = Duration::from_secs(8);

/// One request for the shareable content: how, where its answer goes, when it was made, and whether its
/// waiter has given up (an answer after that is logged as late).
struct Request {
    ask: Ask,
    answer: mpsc::Sender<Result<Sent, String>>,
    asked: Instant,
    late: Arc<AtomicBool>,
}

/// Sends `request` to ScreenCaptureKit from this thread; its completion handler logs and answers.
fn send_request(request: Request) {
    let Request {
        ask,
        answer,
        asked,
        late,
    } = request;
    let Ok(content_class) = class(c"SCShareableContent") else {
        let _ = answer.send(Err("no SCShareableContent".into()));
        return;
    };
    let block = RcBlock::new(move |content: *mut AnyObject, error: *mut AnyObject| {
        let ms = asked.elapsed().as_millis();
        let late = if late.load(Ordering::SeqCst) {
            ", after the wait had ended"
        } else {
            ""
        };
        // SAFETY: `content` is null or a live SCShareableContent ScreenCaptureKit hands the block.
        let result = match unsafe { Retained::retain(content) } {
            Some(content) if error.is_null() => {
                // SAFETY: `content` is a live SCShareableContent; `displays` is an NSArray or null,
                // checked.
                let displays: usize = unsafe {
                    let list: *mut AnyObject = msg_send![&*content, displays];
                    if list.is_null() {
                        0
                    } else {
                        msg_send![list, count]
                    }
                };
                log(&format!(
                    "the screen's content came ({}) after {ms} ms on thread {}{late}: {displays} displays",
                    ask.name(),
                    thread_name()
                ));
                Ok(Sent(content))
            }
            _ => {
                let why = describe(error);
                log(&format!(
                    "the screen's content was refused ({}) after {ms} ms on thread {}{late}: {why}",
                    ask.name(),
                    thread_name()
                ));
                Err(why)
            }
        };
        let _ = answer.send(result);
    });
    log(&format!(
        "asking ScreenCaptureKit for the screen's content ({}) on thread {}, {} ms after the ask",
        ask.name(),
        thread_name(),
        asked.elapsed().as_millis()
    ));
    // SAFETY: SCShareableContent has both class methods (macOS 12.3+; the framework is checked);
    // the block
    // is copied by ScreenCaptureKit and outlives the call.
    unsafe {
        if ask.on_screen() {
            let _: () = msg_send![
                content_class,
                getShareableContentExcludingDesktopWindows: true,
                onScreenWindowsOnly: true,
                completionHandler: &*block
            ];
        } else {
            let _: () = msg_send![content_class, getShareableContentWithCompletionHandler: &*block];
        }
    }
}

/// The main queue's side of a request: sent from the main thread.
extern "C" fn send_on_main(context: *mut c_void) {
    // SAFETY: `context` is the Box `shareable_content` leaked for this call alone, taken back once.
    let request = unsafe { Box::from_raw(context.cast::<Request>()) };
    send_request(*request);
}

/// The displays there are, asked for `ask`'s way and waited for (ASK_WAIT).
fn shareable_content(ask: Ask) -> Result<Sent, String> {
    let (tx, rx) = mpsc::channel::<Result<Sent, String>>();
    let late = Arc::new(AtomicBool::new(false));
    let request = Request {
        ask,
        answer: tx,
        asked: Instant::now(),
        late: late.clone(),
    };
    // SAFETY: libSystem's pthread_main_np takes nothing.
    let on_main = ask.on_main() && unsafe { pthread_main_np() } == 0;
    if on_main {
        log(&format!(
            "the screen's content to be asked for ({}) from the main thread: queued from thread {}",
            ask.name(),
            thread_name()
        ));
        let context = Box::into_raw(Box::new(request)).cast::<c_void>();
        // SAFETY: `_dispatch_main_q` is libdispatch's main queue; `context` is a leaked Box that
        // `send_on_main` takes back.
        unsafe {
            dispatch_async_f(
                std::ptr::addr_of!(_dispatch_main_q).cast(),
                context,
                send_on_main,
            )
        };
    } else {
        send_request(request);
    }
    match rx.recv_timeout(ASK_WAIT) {
        Ok(result) => result.map_err(|why| format!("the screen's content was refused: {why}")),
        Err(_) => {
            late.store(true, Ordering::SeqCst);
            log(&format!(
                "no answer for the screen's content ({}) in {} s{}",
                ask.name(),
                ASK_WAIT.as_secs(),
                if on_main {
                    " (the main thread may not have taken the request: no 'asking' line above)"
                } else {
                    ""
                }
            ));
            Err(format!(
                "the screen's content was not given (no answer in {} s, asked {})",
                ASK_WAIT.as_secs(),
                ask.name()
            ))
        }
    }
}

/// stream:didOutputSampleBuffer:ofType:: the audio's samples, the first channel's, kept for `read`.
extern "C-unwind" fn heard(
    _this: &NSObject,
    _cmd: Sel,
    _stream: *mut AnyObject,
    buffer: *const c_void,
    kind: isize,
) {
    if kind != AUDIO || buffer.is_null() {
        return;
    }
    // SAFETY: `buffer` is the live CMSampleBuffer ScreenCaptureKit hands the callback; at most the
    // block's length is copied into `samples`, which holds `n` f32s.
    unsafe {
        let frames = CMSampleBufferGetNumSamples(buffer).max(0) as usize;
        let block = CMSampleBufferGetDataBuffer(buffer);
        if block.is_null() || frames == 0 {
            return;
        }
        // Float32, not interleaved: the first channel's samples come first.
        let n = frames.min(CMBlockBufferGetDataLength(block) / 4);
        let mut samples = vec![0.0f32; n];
        if CMBlockBufferCopyDataBytes(block, 0, n * 4, samples.as_mut_ptr().cast()) != 0 {
            return;
        }
        let mut kept = HEARD.lock().unwrap_or_else(|e| e.into_inner());
        kept.extend_from_slice(&samples);
        if kept.len() > MOST {
            let extra = kept.len() - MOST;
            kept.drain(..extra);
        }
    }
}

/// The streams' output: an object of a class of Termpaper's that takes their sample buffers.
fn output_class() -> Result<&'static AnyClass, String> {
    static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    CLASS
        .get_or_init(|| {
            let mut builder = ClassBuilder::new(c"TermpaperSoundOutput", NSObject::class())?;
            if let Some(p) = AnyProtocol::get(c"SCStreamOutput") {
                builder.add_protocol(p);
            }
            // SAFETY: `heard`'s signature is the selector's: (id, SEL, SCStream *,
            // CMSampleBufferRef,
            // NSInteger) -> void.
            unsafe {
                builder.add_method(
                    sel!(stream:didOutputSampleBuffer:ofType:),
                    heard as extern "C-unwind" fn(_, _, _, _, _),
                );
            }
            Some(builder.register())
        })
        .ok_or_else(|| "the stream's output class could not be made".into())
}

struct Tap {
    stream: Retained<AnyObject>,
    _output: Retained<AnyObject>,
}

// SAFETY: its objects are used from the capture's thread alone, and ScreenCaptureKit's SCStream may
// be
// used from any thread.
unsafe impl Send for Tap {}

pub fn open() -> Result<Box<dyn Source>, String> {
    framework()?;
    // Not given yet: asked for (the system's prompt, once; after a refusal it asks no more and this is
    // false at once). Not given, nothing is captured: the pages hear silence.
    // SAFETY: CoreGraphics' preflight takes nothing and may be called from any thread.
    let preflight = unsafe { CGPreflightScreenCaptureAccess() };
    log(&format!(
        "opening ScreenCaptureKit's capture on thread {}: the screen recording permission's preflight {}",
        thread_name(),
        if preflight { "given" } else { "not given" }
    ));
    if !preflight {
        // SAFETY: CoreGraphics' request takes nothing.
        let requested = unsafe { CGRequestScreenCaptureAccess() };
        log(&format!(
            "the screen recording permission asked for: {}",
            if requested { "given" } else { "not given" }
        ));
        if !requested {
            return Err(NOT_ALLOWED.into());
        }
    }
    let output_class = output_class()?;
    HEARD.lock().unwrap_or_else(|e| e.into_inner()).clear();
    // The displays there are: asking is what makes the system ask for the permission. Each way (Ask) in
    // turn until one answers.
    let mut why = Vec::new();
    let mut content = None;
    for ask in Ask::chosen() {
        match shareable_content(ask) {
            Ok(got) => {
                content = Some(got.0);
                break;
            }
            Err(e) => why.push(e),
        }
    }
    let Some(content) = content else {
        return Err(why.join("; "));
    };
    // SAFETY: ScreenCaptureKit's classes and selectors are as its headers declare them (macOS 13+,
    // checked
    // by `framework`); each object is live (Retained) or checked for null (a message to nil answers nil);
    // the completion block outlives the call.
    unsafe {
        let displays: *mut AnyObject = msg_send![&*content, displays];
        let display: *mut AnyObject = msg_send![displays, firstObject];
        if display.is_null() {
            return Err("no display to capture the sound of".into());
        }
        let none: Retained<AnyObject> = msg_send![class(c"NSArray")?, array];
        let filter: Allocated<AnyObject> = msg_send![class(c"SCContentFilter")?, alloc];
        let filter: Retained<AnyObject> =
            msg_send![filter, initWithDisplay: display, excludingWindows: &*none];
        let config: Retained<AnyObject> = msg_send![class(c"SCStreamConfiguration")?, new];
        let _: () = msg_send![&*config, setCapturesAudio: true];
        let _: () = msg_send![&*config, setSampleRate: RATE as isize];
        let _: () = msg_send![&*config, setChannelCount: 1isize];
        let _: () = msg_send![&*config, setWidth: 2usize];
        let _: () = msg_send![&*config, setHeight: 2usize];
        let _: () = msg_send![&*config, setShowsCursor: false];
        let second = CMTime {
            value: 1,
            timescale: 1,
            flags: 1,
            epoch: 0,
        };
        let _: () = msg_send![&*config, setMinimumFrameInterval: second];
        let stream: Allocated<AnyObject> = msg_send![class(c"SCStream")?, alloc];
        let stream: Retained<AnyObject> = msg_send![
            stream,
            initWithFilter: &*filter,
            configuration: &*config,
            delegate: std::ptr::null_mut::<AnyObject>()
        ];
        let output: Retained<AnyObject> = msg_send![output_class, new];
        for kind in [AUDIO, SCREEN] {
            let mut error: *mut AnyObject = std::ptr::null_mut();
            let added: bool = msg_send![
                &*stream,
                addStreamOutput: &*output,
                type: kind,
                sampleHandlerQueue: std::ptr::null_mut::<AnyObject>(),
                error: &mut error
            ];
            if !added {
                return Err(format!("the stream's output: {}", describe(error)));
            }
        }
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        let started = RcBlock::new(move |error: *mut AnyObject| {
            let _ = tx.send(if error.is_null() {
                Ok(())
            } else {
                Err(describe(error))
            });
        });
        let _: () = msg_send![&*stream, startCaptureWithCompletionHandler: &*started];
        let begun = Instant::now();
        let started = rx
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| "the capture did not say it started".to_string())
            .and_then(|r| r);
        log(&match &started {
            Ok(()) => format!(
                "ScreenCaptureKit's capture started after {} ms",
                begun.elapsed().as_millis()
            ),
            Err(e) => format!("ScreenCaptureKit's capture did not start: {e}"),
        });
        if let Err(e) = started {
            // A capture that never said it started may start later: stopped, so it does not run on with
            // nobody reading it.
            let _: () = msg_send![
                &*stream,
                stopCaptureWithCompletionHandler: std::ptr::null_mut::<AnyObject>()
            ];
            return Err(e);
        }
        Ok(Box::new(Tap {
            stream,
            _output: output,
        }))
    }
}

impl Source for Tap {
    fn rate(&self) -> u32 {
        RATE
    }

    fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
        std::thread::sleep(Duration::from_millis(10));
        out.append(&mut HEARD.lock().unwrap_or_else(|e| e.into_inner()));
        Ok(())
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        // SAFETY: `stream` is live; a null completion handler is allowed.
        unsafe {
            let _: () = msg_send![
                &*self.stream,
                stopCaptureWithCompletionHandler: std::ptr::null_mut::<AnyObject>()
            ];
        }
    }
}
