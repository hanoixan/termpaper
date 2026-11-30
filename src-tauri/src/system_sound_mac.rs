//! The Mac's system sound for background pages (system_sound.rs): ScreenCaptureKit's audio of the main
//! display (macOS 13 and later), which needs the screen recording permission. Termpaper asks for it
//! (CGRequestScreenCaptureAccess: the system's prompt, the first time) when a page first listens with the
//! setting on and it is not given yet; until it is given nothing is captured and the pages hear silence.
//! The system asks on behalf of the app that started Termpaper's process (Termpaper itself, or in a
//! harness run, Termpaper Harness). The framework is loaded as it is first used, so
//! a Mac without it starts as ever. The stream's picture is 2 x 2 pixels once a second, and dropped.

use crate::system_sound::Source;
use block2::RcBlock;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, ClassBuilder, NSObject, Sel};
use objc2::{msg_send, sel, ClassType, Encode, Encoding};
use std::ffi::{c_char, c_void, CStr};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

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
unsafe impl Send for Sent {}

fn class(name: &CStr) -> Result<&'static AnyClass, String> {
    AnyClass::get(name).ok_or_else(|| format!("no {}", name.to_string_lossy()))
}

/// ScreenCaptureKit, loaded once.
fn framework() -> Result<(), String> {
    static LOADED: OnceLock<bool> = OnceLock::new();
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

fn describe(error: *mut AnyObject) -> String {
    if error.is_null() {
        return "no reason given".into();
    }
    unsafe {
        let text: *mut AnyObject = msg_send![error, localizedDescription];
        if text.is_null() {
            return "no reason given".into();
        }
        let utf8: *const c_char = msg_send![text, UTF8String];
        if utf8.is_null() {
            "no reason given".into()
        } else {
            CStr::from_ptr(utf8).to_string_lossy().into_owned()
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

// Its objects are used from the capture's thread alone (ScreenCaptureKit's are thread-safe).
unsafe impl Send for Tap {}

pub fn open() -> Result<Box<dyn Source>, String> {
    framework()?;
    // Not given yet: asked for (the system's prompt, once; after a refusal it asks no more and this is
    // false at once). Not given, nothing is captured: the pages hear silence.
    if !unsafe { CGPreflightScreenCaptureAccess() } && !unsafe { CGRequestScreenCaptureAccess() } {
        return Err(NOT_ALLOWED.into());
    }
    let output_class = output_class()?;
    HEARD.lock().unwrap_or_else(|e| e.into_inner()).clear();
    unsafe {
        // The displays there are: asking is what makes the system ask for the permission.
        let (tx, rx) = mpsc::channel::<Result<Sent, String>>();
        let block = RcBlock::new(move |content: *mut AnyObject, error: *mut AnyObject| {
            let _ = tx.send(match Retained::retain(content) {
                Some(content) if error.is_null() => Ok(Sent(content)),
                _ => Err(describe(error)),
            });
        });
        let _: () = msg_send![class(c"SCShareableContent")?, getShareableContentWithCompletionHandler: &*block];
        let content = rx
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| "the screen's content was not given".to_string())??
            .0;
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
        rx.recv_timeout(Duration::from_secs(10))
            .map_err(|_| "the capture did not say it started".to_string())??;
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
        unsafe {
            let _: () = msg_send![
                &*self.stream,
                stopCaptureWithCompletionHandler: std::ptr::null_mut::<AnyObject>()
            ];
        }
    }
}
