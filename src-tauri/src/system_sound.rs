//! What the system plays, for background pages that react to sound (Settings' "Backgrounds may react to
//! sound", off by default; docs/termpaper-usage.md, "Backgrounds that react to sound").
//!
//! - Captured from the system's own output: WASAPI loopback on the default render device (Windows), the
//!   default sink's monitor through PulseAudio or PipeWire's PulseAudio service (Linux: libpulse-simple,
//!   opened as the program runs, so a system without it captures nothing), and ScreenCaptureKit's audio on
//!   the Mac (it needs the screen recording permission; the system asks the first time).
//! - Only while a window wants it (`background_sound`): its background page asked for sound, the setting is
//!   on, and the window is shown (src/background-page.ts says when). With no window wanting it nothing is
//!   captured, and the capture's thread ends.
//! - A window is given a 32-band spectrum and a loudness level, each 0 to 1, about 30 times a second
//!   (`EVENT`), and never a sample: its page gets the same through its runtime (background_page.rs).
//! - Captured once, for every window: each frame is stamped by one clock (`capture_clock`: the wall clock
//!   when Termpaper first captured, run on by a monotonic one, so it never steps back) and the same frame,
//!   with the same stamp, goes to every window that wants sound. A window that comes to want it while the
//!   capture runs is handed the frames of the last `RECENT` first (`background_sound`'s answer), so its
//!   pages hold the same record of what was heard as every other window's, and the pages' kit finds the
//!   same onsets at the same times in all of them. Only when the capture itself starts do all windows
//!   start from nothing together: their first onsets come once the kit's look-back has filled (under a
//!   second; its slow gates, about two).
//! - Leveled before it is analyzed (`Agc`): a slow automatic gain brings what is heard toward one loudness
//!   (`TARGET_DB`), so loud and quiet music give the bands the same range and onsets of the same size. Its
//!   gain is held under `MAX_GAIN_DB`, so silence stays silent and a faint hiss is never raised to music.
//! - The dev harness may ask for a made-up sound in place of the system's (`synthetic`), where a check can
//!   have none, at a level of its choosing (the gain's check). Only the harness asks for one: with it off,
//!   the pages are given the system's sound, or nothing.

use serde::Serialize;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The spectrum's bands.
pub const BANDS: usize = 32;
/// The event each wanting window is sent a frame of sound in.
pub const EVENT: &str = "termpaper://sound";
/// How often a frame is sent: about 30 times a second.
const FRAME: Duration = Duration::from_millis(33);
/// The samples each spectrum is made from (at 48 kHz, 43 ms).
const FFT_SIZE: usize = 2048;
/// The fewest FFT bins a band is read from.
const MIN_BINS: usize = 4;
/// The level a sound at the gain's target is given, and the dB that move it from 0 to 1.
const LEVEL_AT: f32 = 0.4;
const LEVEL_DB: f32 = 40.0;
/// The bands' range, Hz: low and high edge.
const LOW_HZ: f32 = 30.0;
const HIGH_HZ: f32 = 16_000.0;
/// How long no samples at all count as silence (WASAPI's loopback sends none while nothing plays).
const SILENT_AFTER: Duration = Duration::from_millis(60);
/// How long a capture that could not start waits before it is tried again.
const RETRY: Duration = Duration::from_secs(5);
/// The frames kept for a window that comes to want sound while the capture runs: a little more than the
/// pages' record of what they heard (the kit keeps 20.5 s).
const RECENT: Duration = Duration::from_millis(21_000);
/// How many times the system's sound is tried before the capture gives up until no window wants it. Once
/// on the Mac: each try there may ask for the screen recording permission again.
const TRIES: u32 = if cfg!(target_os = "macos") { 1 } else { 3 };
/// The loudness the automatic gain brings what is heard toward (RMS, dB of full scale).
const TARGET_DB: f32 = -24.0;
/// The most the gain raises a quiet sound, and the most it lowers a loud one (dB): silence stays silent,
/// and a hiss 70 dB down is still far below the bands' floor after it.
const MAX_GAIN_DB: f32 = 24.0;
const MIN_GAIN_DB: f32 = -30.0;
/// How quickly the gain's loudness follows a louder sound (s), and a quieter one: a loud passage is turned
/// down within a moment, a quiet one brought up over a few seconds (about 3.5 dB a second), so a break in
/// the music is not raised at once.
const AGC_ATTACK: f32 = 0.4;
const AGC_RELEASE: f32 = 1.2;

/// One frame of sound, as a window is given it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Frame {
    /// Each band's strength, 0 to 1, lowest band first.
    pub bands: Vec<f32>,
    /// How loud it is, 0 to 1.
    pub level: f32,
    /// When it was heard: milliseconds since the epoch (UTC). Every window is sent the same frames with the
    /// same times, so each finds the same onsets in them (the pages' kit).
    pub at: u64,
}

/// Where the samples come from.
pub(crate) trait Source: Send {
    /// Samples a second.
    fn rate(&self) -> u32;
    /// Mono samples appended to `out`: those there are now, waiting a little (some ms) for them.
    fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String>;
}

struct Capture {
    stop: Arc<AtomicBool>,
}

/// The dev harness's made-up sound (only it asks for one).
#[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Synth {
    #[default]
    Off,
    /// Music at this level (1, its own; 0.03, 30 dB quieter).
    Music(f32),
    Noise,
}

#[derive(Default)]
struct State {
    /// The windows that want sound now, by label.
    wanting: BTreeSet<String>,
    capture: Option<Capture>,
    /// The harness's made-up sound, in place of the system's: none, music, or white noise.
    synthetic: Synth,
    /// What the capture runs from now ("system" or "synthetic"), None while it is not running.
    source: Option<&'static str>,
    /// Why the system's sound could not be had, last time it was tried.
    error: Option<String>,
    /// The frames of the last `RECENT`, oldest first: what a window that comes to want sound is handed.
    recent: std::collections::VecDeque<Frame>,
}

fn state() -> std::sync::MutexGuard<'static, State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// The frames sent since Termpaper started (the dev harness reads it).
static FRAMES: AtomicU64 = AtomicU64::new(0);
/// The automatic gain's last gain, dB (an f32's bits; the dev harness reads it).
static GAIN_DB: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// Window `label` wants sound (`on`) or not; the capture starts with the first window to want it and
/// stops when none does. Its answer, when it wants it: the frames of the last `RECENT` (none when the
/// capture is only starting), oldest first, which no `EVENT` will bring it again: the frames after them
/// come to it as `EVENT`s.
#[tauri::command]
pub fn background_sound(window: tauri::WebviewWindow, on: bool) -> Vec<Frame> {
    use tauri::Manager;
    set_wanted(window.app_handle(), window.label(), on)
}

/// The clock every frame is stamped by, in milliseconds since the epoch (UTC): the wall clock when it was
/// first read, run on by a monotonic clock from then, so one capture and the next, and every window, share
/// it, and it never steps back when the system's clock is set.
fn capture_clock() -> u64 {
    static START: OnceLock<(u64, Instant)> = OnceLock::new();
    let (wall, mono) = START.get_or_init(|| {
        let wall = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        (wall, Instant::now())
    });
    wall + mono.elapsed().as_millis() as u64
}

/// A frame heard: kept among the recent ones, and the windows to send it to (both at once, under the
/// state's lock, so a window that comes to want sound either finds it among the recent frames it is
/// handed or is sent it, never both, never neither).
fn keep_heard(frame: &Frame, stop: &AtomicBool) -> Vec<String> {
    let mut s = state();
    // (a capture told to stop keeps nothing more: the next capture's recent frames are its own)
    if stop.load(Ordering::SeqCst) {
        return Vec::new();
    }
    s.recent.push_back(frame.clone());
    let keep_from = frame.at.saturating_sub(RECENT.as_millis() as u64);
    while s.recent.front().is_some_and(|f| f.at < keep_from) {
        s.recent.pop_front();
    }
    s.wanting.iter().cloned().collect()
}

fn set_wanted(app: &tauri::AppHandle, label: &str, on: bool) -> Vec<Frame> {
    let mut s = state();
    let changed = if on {
        s.wanting.insert(label.to_string())
    } else {
        s.wanting.remove(label)
    };
    if changed {
        crate::applog::info(&format!(
            "sound: window {label} {}; {} wanting it",
            if on { "wants it" } else { "does not want it" },
            s.wanting.len()
        ));
    }
    reconcile(&mut s, app);
    if on && s.capture.is_some() {
        s.recent.iter().cloned().collect()
    } else {
        Vec::new()
    }
}

/// The window is gone: it wants no sound.
pub fn forget(app: &tauri::AppHandle, label: &str) {
    let mut s = state();
    if s.wanting.remove(label) {
        reconcile(&mut s, app);
    }
}

/// The capture running while any window wants sound, and only then.
fn reconcile(s: &mut State, app: &tauri::AppHandle) {
    if s.wanting.is_empty() {
        if let Some(c) = s.capture.take() {
            c.stop.store(true, Ordering::SeqCst);
            s.source = None;
            s.recent.clear();
            crate::applog::info("sound: no window wants it: the capture stops");
        }
        return;
    }
    if s.capture.is_some() {
        return;
    }
    let stop = Arc::new(AtomicBool::new(false));
    let synthetic = s.synthetic;
    s.capture = Some(Capture { stop: stop.clone() });
    s.source = None;
    let app = app.clone();
    let started = std::thread::Builder::new()
        .name("system-sound".into())
        .spawn(move || run(&app, &stop, synthetic));
    if let Err(e) = started {
        crate::applog::warn(&format!("sound: the capture's thread did not start: {e}"));
        s.capture = None;
    }
}

fn open(synthetic: Synth) -> Result<Box<dyn Source>, String> {
    match synthetic {
        Synth::Off => platform::open(),
        Synth::Music(level) => Ok(Box::new(Synthetic {
            level,
            ..Synthetic::default()
        })),
        Synth::Noise => Ok(Box::new(Synthetic {
            noise_only: true,
            ..Synthetic::default()
        })),
    }
}

/// The capture's thread: samples read, and each FRAME a frame sent to every wanting window, until told
/// to stop.
fn run(app: &tauri::AppHandle, stop: &AtomicBool, synthetic: Synth) {
    use tauri::Emitter;
    let what = if synthetic == Synth::Off {
        "system"
    } else {
        "synthetic"
    };
    let mut failed = 0;
    while !stop.load(Ordering::SeqCst) {
        let mut source = match open(synthetic) {
            Ok(source) => source,
            Err(e) => {
                failed += 1;
                crate::applog::warn(&format!("sound: the system's sound could not be had: {e}"));
                state().error = Some(e);
                if failed >= TRIES {
                    crate::applog::warn("sound: not tried again until a window wants it anew");
                    return;
                }
                if !wait(stop, RETRY) {
                    return;
                }
                continue;
            }
        };
        {
            let mut s = state();
            if !stop.load(Ordering::SeqCst) {
                s.source = Some(what);
                s.error = None;
            }
        }
        crate::applog::info(&format!(
            "sound: capturing the {what} sound at {} Hz",
            source.rate()
        ));
        let mut agc = Agc::new(source.rate());
        let mut analyzer = Analyzer::new(source.rate());
        let mut samples = Vec::with_capacity(FFT_SIZE);
        let mut next = Instant::now() + FRAME;
        // WASAPI's loopback gives nothing while nothing plays: that time is silence.
        let mut heard = Instant::now();
        let broke = loop {
            if stop.load(Ordering::SeqCst) {
                break None;
            }
            samples.clear();
            if let Err(e) = source.read(&mut samples) {
                break Some(e);
            }
            let now = Instant::now();
            if samples.is_empty() {
                let quiet = now.duration_since(heard);
                if quiet > SILENT_AFTER {
                    let n = (quiet.as_secs_f32() * source.rate() as f32) as usize;
                    samples.resize(n.min(FFT_SIZE), 0.0);
                    heard = now;
                }
            } else {
                heard = now;
            }
            agc.process(&mut samples);
            GAIN_DB.store(agc.gain_db().to_bits(), Ordering::Relaxed);
            analyzer.push(&samples);
            if now < next {
                continue;
            }
            next = (next + FRAME).max(now);
            let mut frame = analyzer.frame();
            frame.at = capture_clock();
            for label in keep_heard(&frame, stop) {
                let _ = app.emit_to(label.as_str(), EVENT, &frame);
            }
            FRAMES.fetch_add(1, Ordering::Relaxed);
        };
        drop(source);
        match broke {
            None => return,
            Some(e) => {
                crate::applog::warn(&format!("sound: the capture broke ({e}): tried again"));
                state().source = None;
                if !wait(stop, Duration::from_millis(500)) {
                    return;
                }
            }
        }
    }
}

/// Waits `how_long`, or less when told to stop: whether it was not.
fn wait(stop: &AtomicBool, how_long: Duration) -> bool {
    let end = Instant::now() + how_long;
    while Instant::now() < end {
        if stop.load(Ordering::SeqCst) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    !stop.load(Ordering::SeqCst)
}

/// The dev harness's `background.sound`: with `synthetic`, made-up sound from now on (or the system's
/// again), the capture started again if it runs; and what the capture is doing.
#[cfg(feature = "dev-harness")]
pub fn harness(app: &tauri::AppHandle, params: &serde_json::Value) -> serde_json::Value {
    // The screen recording permission forgotten for an app (`resetPermission`: its bundle id), so the
    // system asks again (the Mac's permission step by hand); elsewhere nothing to forget.
    let reset = params["resetPermission"].as_str().map(reset_permission);
    let mut s = state();
    let level = params["level"]
        .as_f64()
        .map_or(1.0, |l| l.clamp(0.0, 1.0) as f32);
    let asked = match &params["synthetic"] {
        serde_json::Value::Bool(true) => Some(Synth::Music(level)),
        serde_json::Value::Bool(false) => Some(Synth::Off),
        serde_json::Value::String(k) if k == "music" => Some(Synth::Music(level)),
        serde_json::Value::String(k) if k == "noise" => Some(Synth::Noise),
        _ => None,
    };
    if let Some(on) = asked {
        if on != s.synthetic {
            s.synthetic = on;
            if let Some(c) = s.capture.take() {
                c.stop.store(true, Ordering::SeqCst);
                s.source = None;
                s.recent.clear();
            }
            reconcile(&mut s, app);
        }
    }
    // What the windows were given in the last 2 s: the mean of every band of every frame, and the mean
    // level (silence, 0).
    let last = s.recent.back().map_or(0, |f| f.at);
    let heard: Vec<&Frame> = s.recent.iter().filter(|f| f.at + 2000 > last).collect();
    // (As f64s rounded to a few places: an f32 widened would read 0.03 as 0.029999999.)
    let round = |v: f32, places: i32| {
        let k = 10f64.powi(places);
        (f64::from(v) * k).round() / k
    };
    let mean = |f: &dyn Fn(&Frame) -> f32| {
        if heard.is_empty() {
            0.0
        } else {
            round(
                heard.iter().map(|x| f(x)).sum::<f32>() / heard.len() as f32,
                3,
            )
        }
    };
    let bands = mean(&|f| f.bands.iter().sum::<f32>() / f.bands.len().max(1) as f32);
    let level = mean(&|f| f.level);
    // In the keys' order, as either of serde_json's maps writes them.
    serde_json::json!({
        "bandsMean": bands,
        "capturing": s.source.is_some(),
        "error": s.error,
        "frames": FRAMES.load(Ordering::Relaxed),
        "gainDb": round(f32::from_bits(GAIN_DB.load(Ordering::Relaxed)), 1),
        "level": match s.synthetic {
            Synth::Music(l) => serde_json::json!(round(l, 4)),
            _ => serde_json::Value::Null,
        },
        "levelMean": level,
        "permissionReset": reset,
        "recent": s.recent.len(),
        "running": s.capture.is_some(),
        "screenRecording": platform::allowed(),
        "source": s.source,
        "synthetic": match s.synthetic {
            Synth::Off => serde_json::json!(false),
            Synth::Music(_) => serde_json::json!("music"),
            Synth::Noise => serde_json::json!("noise"),
        },
        "wanting": s.wanting.iter().collect::<Vec<_>>(),
    })
}

/// The automatic gain: what is heard brought toward `TARGET_DB` before it is analyzed, so loud and quiet
/// music give the same range. Its loudness (mean power) follows the sound, quickly up and slowly down, and
/// the gain is what brings that loudness to the target, held between `MIN_GAIN_DB` and `MAX_GAIN_DB`: a
/// sound the same but for its level comes out the same, and silence comes out silent. It starts at the
/// first sound heard (not from a guess), so the capture's first frames are already leveled.
struct Agc {
    /// The loudness followed, mean power; None until something is heard.
    power: Option<f32>,
    /// How far it follows each block toward a louder block's power, and toward a quieter one's.
    up: f32,
    down: f32,
    /// The samples of a block (about 10 ms), and the block's power so far.
    block: usize,
    sum: f32,
    n: usize,
    gain: f32,
}

impl Agc {
    fn new(rate: u32) -> Self {
        let rate = rate.max(8000) as f32;
        let block = (rate / 100.0) as usize;
        let dt = block as f32 / rate;
        Agc {
            power: None,
            up: 1.0 - (-dt / AGC_ATTACK).exp(),
            down: 1.0 - (-dt / AGC_RELEASE).exp(),
            block,
            sum: 0.0,
            n: 0,
            gain: 1.0,
        }
    }

    fn process(&mut self, samples: &mut [f32]) {
        for s in samples.iter_mut() {
            let x = if s.is_finite() { *s } else { 0.0 };
            *s = x * self.gain;
            self.sum += x * x;
            self.n += 1;
            if self.n < self.block {
                continue;
            }
            let p = self.sum / self.n as f32;
            (self.sum, self.n) = (0.0, 0);
            let power = match self.power {
                // It starts at the first block heard.
                None if p > 0.0 => p,
                None => continue,
                Some(was) => was + (p - was) * if p > was { self.up } else { self.down },
            };
            self.power = Some(power);
            self.gain = (db_power(TARGET_DB) / power.max(1e-30))
                .sqrt()
                .clamp(db_gain(MIN_GAIN_DB), db_gain(MAX_GAIN_DB));
        }
    }

    fn gain_db(&self) -> f32 {
        20.0 * self.gain.log10()
    }
}

fn db_power(db: f32) -> f32 {
    10f32.powf(db / 10.0)
}

fn db_gain(db: f32) -> f32 {
    10f32.powf(db / 20.0)
}

/// `tccutil reset ScreenCapture <app>` on the Mac: the app's screen recording permission forgotten.
#[cfg(feature = "dev-harness")]
fn reset_permission(app: &str) -> Result<(), String> {
    if app.is_empty()
        || !app
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err(format!("not a bundle id: {app}"));
    }
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let out = std::process::Command::new("/usr/bin/tccutil")
        .args(["reset", "ScreenCapture", app])
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Samples made into frames: the last FFT_SIZE samples' spectrum in BANDS log-spaced bands, and their
/// loudness, each eased (quick to rise, slower to fall) and scaled to 0..1.
struct Analyzer {
    ring: Vec<f32>,
    at: usize,
    window: Vec<f32>,
    /// Each band's first and last FFT bin.
    edges: Vec<(usize, usize)>,
    bands: [f32; BANDS],
    level: f32,
    re: Vec<f32>,
    im: Vec<f32>,
}

impl Analyzer {
    fn new(rate: u32) -> Self {
        let rate = rate.max(8000);
        let window = (0..FFT_SIZE)
            .map(|i| {
                0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE - 1) as f32).cos()
            })
            .collect();
        let bin_hz = rate as f32 / FFT_SIZE as f32;
        let high = HIGH_HZ.min(rate as f32 / 2.0 - bin_hz);
        let edges = (0..BANDS)
            .map(|b| {
                let f0 = LOW_HZ * (high / LOW_HZ).powf(b as f32 / BANDS as f32);
                let f1 = LOW_HZ * (high / LOW_HZ).powf((b + 1) as f32 / BANDS as f32);
                let lo = ((f0 / bin_hz).floor() as usize).max(1);
                let hi = ((f1 / bin_hz).ceil() as usize)
                    .max(lo + 1)
                    .min(FFT_SIZE / 2);
                // At least MIN_BINS bins round the band's middle: a low band of one or two bins reads
                // a noise's chance swings as loud as a kick.
                if hi - lo < MIN_BINS {
                    let lo = ((lo + hi) / 2).saturating_sub(MIN_BINS / 2).max(1);
                    (lo, (lo + MIN_BINS).min(FFT_SIZE / 2))
                } else {
                    (lo, hi)
                }
            })
            .collect();
        Analyzer {
            ring: vec![0.0; FFT_SIZE],
            at: 0,
            window,
            edges,
            bands: [0.0; BANDS],
            level: 0.0,
            re: vec![0.0; FFT_SIZE],
            im: vec![0.0; FFT_SIZE],
        }
    }

    fn push(&mut self, samples: &[f32]) {
        for &s in samples {
            self.ring[self.at] = if s.is_finite() { s } else { 0.0 };
            self.at = (self.at + 1) % FFT_SIZE;
        }
    }

    fn frame(&mut self) -> Frame {
        let mut sum = 0.0f32;
        for i in 0..FFT_SIZE {
            let s = self.ring[(self.at + i) % FFT_SIZE];
            // The loudness of the last quarter (about 10 ms at 48 kHz: the latest).
            if i >= FFT_SIZE * 3 / 4 {
                sum += s * s;
            }
            self.re[i] = s * self.window[i];
            self.im[i] = 0.0;
        }
        fft(&mut self.re, &mut self.im);
        // A full-scale sine's bin is FFT_SIZE/4 with the Hann window: magnitudes relative to that.
        let full = FFT_SIZE as f32 / 4.0;
        for (b, &(lo, hi)) in self.edges.iter().enumerate() {
            // The band's mean power per bin: white noise, the same in every bin, reads the same in every
            // band (its highs no louder than its bass).
            let mut power = 0.0f32;
            for k in lo..hi {
                power += self.re[k] * self.re[k] + self.im[k] * self.im[k];
            }
            let db = 10.0
                * (power / (hi - lo) as f32 / (full * full))
                    .max(1e-12)
                    .log10();
            // -70 dB is nothing, -10 dB all.
            let v = ((db + 70.0) / 60.0).clamp(0.0, 1.0);
            self.bands[b] = ease(self.bands[b], v);
        }
        let rms = (sum / (FFT_SIZE / 4) as f32).sqrt();
        let db = 20.0 * rms.max(1e-9).log10();
        // After the gain the sound's loudness is about TARGET_DB: that is LEVEL_AT, and each dB louder or
        // quieter moves it 1/LEVEL_DB (the pages' slow gates open at 0.35 to 0.5: a passage louder than
        // what came before, kept up).
        self.level = ease(
            self.level,
            (LEVEL_AT + (db - TARGET_DB) / LEVEL_DB).clamp(0.0, 1.0),
        );
        Frame {
            bands: self.bands.iter().map(|v| round3(*v)).collect(),
            level: round3(self.level),
            at: 0,
        }
    }
}

/// Up at once, down by a share of the way each frame.
fn ease(was: f32, now: f32) -> f32 {
    if now >= was {
        now
    } else {
        was + (now - was) * 0.25
    }
}

fn round3(v: f32) -> f32 {
    (v * 1000.0).round() / 1000.0
}

/// An in-place radix-2 FFT of `re` + i`im` (their length a power of two).
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -2.0 * std::f32::consts::PI / len as f32;
        let (wr, wi) = (angle.cos(), angle.sin());
        for start in (0..n).step_by(len) {
            let (mut cr, mut ci) = (1.0f32, 0.0f32);
            for k in 0..len / 2 {
                let a = start + k;
                let b = a + len / 2;
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                let next = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = next;
            }
        }
        len <<= 1;
    }
}

/// Made-up sound for the dev harness, made as the time passes: music (a kick twice a second, a bass line,
/// a chord and a hiss of hats), or white noise whose level changes every 1.5 s.
struct Synthetic {
    t: u64,
    started: Option<Instant>,
    noise: u32,
    noise_only: bool,
    /// The music's level: 1, its own.
    level: f32,
}

impl Default for Synthetic {
    fn default() -> Self {
        Synthetic {
            t: 0,
            started: None,
            noise: 0,
            noise_only: false,
            level: 1.0,
        }
    }
}

impl Source for Synthetic {
    fn rate(&self) -> u32 {
        48_000
    }

    fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
        std::thread::sleep(Duration::from_millis(10));
        let started = *self.started.get_or_insert_with(Instant::now);
        let due = (started.elapsed().as_secs_f64() * 48_000.0) as u64;
        while self.t < due {
            out.push(self.next_sample());
        }
        Ok(())
    }
}

impl Synthetic {
    /// The next sample (at 48 kHz).
    fn next_sample(&mut self) -> f32 {
        let t = self.t as f32 / 48_000.0;
        self.t += 1;
        let tau = std::f32::consts::TAU;
        self.noise = self
            .noise
            .wrapping_mul(1_664_525)
            .wrapping_add(1_013_904_223);
        let hiss = (self.noise >> 9) as f32 / (1u32 << 23) as f32 - 0.5;
        if self.noise_only {
            let level = [0.05, 0.4, 1.0, 0.15, 0.7][(t / 1.5) as usize % 5];
            return (hiss * 2.0 * level).clamp(-1.0, 1.0);
        }
        let beat = t * 2.0 % 1.0;
        let kick = (tau * (50.0 + 90.0 * (-beat * 30.0).exp()) * beat).sin() * (-beat * 8.0).exp();
        let bass_hz = [55.0, 55.0, 65.4, 49.0][(t / 2.0) as usize % 4];
        let bass = (tau * bass_hz * t).sin() * 0.3;
        let chord: f32 = [220.0, 277.2, 329.6]
            .iter()
            .map(|f| (tau * f * t).sin())
            .sum::<f32>()
            * 0.06
            * (0.6 + 0.4 * (tau * 0.25 * t).sin());
        let hat = hiss * 0.25 * (-((t * 4.0 + 0.5) % 1.0) * 20.0).exp();
        (kick * 0.6 + bass + chord + hat).clamp(-1.0, 1.0) * self.level
    }
}

#[cfg(windows)]
mod platform {
    //! WASAPI loopback: the default render device's mix, as it plays.
    use super::Source;
    use windows::core::GUID;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    /// COM on the capture thread, as `open_loopback` initialized it: uninitialized when dropped, if the
    /// initialization counted (S_OK or S_FALSE). Declared after the interfaces that need it, so they are
    /// released first.
    struct Com(bool);

    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: pairs with the CoInitializeEx that succeeded on this same thread.
                unsafe { CoUninitialize() };
            }
        }
    }

    /// KSDATAFORMAT_SUBTYPE_IEEE_FLOAT.
    const FLOAT: GUID = GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

    struct Loopback {
        client: IAudioClient,
        capture: IAudioCaptureClient,
        rate: u32,
        channels: usize,
        float: bool,
        bits: u16,
        /// Last: dropped after the interfaces above.
        _com: Com,
    }

    // The interfaces are the capture thread's alone, made and used there (COM's multithreaded apartment).
    unsafe impl Send for Loopback {}

    /// Whether the system lets Termpaper capture its sound without asking: not asked here.
    #[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
    pub fn allowed() -> Option<bool> {
        None
    }

    pub fn open() -> Result<Box<dyn Source>, String> {
        // SAFETY: called on the capture thread, which keeps the returned interfaces (`Loopback:
        // Send`).
        unsafe { open_loopback() }
            .map(|l| Box::new(l) as Box<dyn Source>)
            .map_err(|e| e.to_string())
    }

    /// # Safety
    /// Call on the thread that will use the returned interfaces.
    unsafe fn open_loopback() -> windows::core::Result<Loopback> {
        // The thread's apartment; already set (S_FALSE) is as good. Its guard is made first, so on any
        // early return below the interfaces made after it are released before it uninitializes.
        let com = Com(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
        let format = client.GetMixFormat()?;
        // SAFETY: GetMixFormat returned a valid WAVEFORMATEX, freed only below; an EXTENSIBLE tag
        // promises the longer struct.
        let f: WAVEFORMATEX = std::ptr::read_unaligned(format);
        let tag = f.wFormatTag;
        let float = tag == WAVE_FORMAT_IEEE_FLOAT
            || (tag == WAVE_FORMAT_EXTENSIBLE && {
                let ext = format as *const WAVEFORMATEXTENSIBLE;
                std::ptr::addr_of!((*ext).SubFormat).read_unaligned() == FLOAT
            });
        // A 200 ms buffer (100 ns units), read every 10 ms.
        let started = client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            2_000_000,
            0,
            format,
            None,
        );
        CoTaskMemFree(Some(format as *const _));
        started?;
        let capture: IAudioCaptureClient = client.GetService()?;
        client.Start()?;
        Ok(Loopback {
            client,
            capture,
            rate: f.nSamplesPerSec,
            channels: usize::from(f.nChannels.max(1)),
            float,
            bits: f.wBitsPerSample,
            _com: com,
        })
    }

    impl Source for Loopback {
        fn rate(&self) -> u32 {
            self.rate
        }

        fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
            std::thread::sleep(std::time::Duration::from_millis(10));
            // SAFETY: the interfaces are used on the thread that made them.
            unsafe { self.drain(out) }.map_err(|e| e.to_string())
        }
    }

    impl Loopback {
        /// # Safety
        /// Call on the thread that made the interfaces. Reads `frames * channels` samples of the mix
        /// format from the buffer GetBuffer hands out, which holds that many.
        unsafe fn drain(&mut self, out: &mut Vec<f32>) -> windows::core::Result<()> {
            while self.capture.GetNextPacketSize()? > 0 {
                let mut data = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                self.capture
                    .GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                let n = frames as usize;
                let silent = flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0;
                if silent || data.is_null() {
                    out.extend(std::iter::repeat_n(0.0, n));
                } else {
                    let c = self.channels;
                    for i in 0..n {
                        let mut sum = 0.0f32;
                        for ch in 0..c {
                            let k = i * c + ch;
                            sum += match (self.float, self.bits) {
                                (true, _) => (data as *const f32).add(k).read_unaligned(),
                                (false, 16) => {
                                    f32::from((data as *const i16).add(k).read_unaligned())
                                        / 32768.0
                                }
                                (false, 32) => {
                                    (data as *const i32).add(k).read_unaligned() as f32
                                        / 2_147_483_648.0
                                }
                                _ => 0.0,
                            };
                        }
                        out.push(sum / c as f32);
                    }
                }
                self.capture.ReleaseBuffer(frames)?;
            }
            Ok(())
        }
    }

    impl Drop for Loopback {
        fn drop(&mut self) {
            // SAFETY: the client is live; Stop takes no pointers.
            if let Err(e) = unsafe { self.client.Stop() } {
                crate::applog::warn(&format!("system sound: the loopback did not stop: {e}"));
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    //! The default sink's monitor, through libpulse-simple (PulseAudio's, or PipeWire's PulseAudio
    //! service), opened as the program runs: no build-time dependency, and none needed to run without it.
    use super::Source;
    use std::ffi::{c_char, c_int, c_void, CStr};
    use std::sync::OnceLock;

    const RATE: u32 = 48_000;
    /// PA_STREAM_RECORD.
    const RECORD: c_int = 2;
    /// PA_SAMPLE_FLOAT32LE.
    const FLOAT32LE: c_int = 5;
    /// The samples read at once: about 10 ms.
    const CHUNK: usize = 480;

    #[repr(C)]
    struct SampleSpec {
        format: c_int,
        rate: u32,
        channels: u8,
    }

    #[repr(C)]
    struct BufferAttr {
        maxlength: u32,
        tlength: u32,
        prebuf: u32,
        minreq: u32,
        fragsize: u32,
    }

    type New = unsafe extern "C" fn(
        *const c_char,
        *const c_char,
        c_int,
        *const c_char,
        *const c_char,
        *const SampleSpec,
        *const c_void,
        *const BufferAttr,
        *mut c_int,
    ) -> *mut c_void;
    type ReadFn = unsafe extern "C" fn(*mut c_void, *mut c_void, usize, *mut c_int) -> c_int;
    type Free = unsafe extern "C" fn(*mut c_void);
    type StrError = unsafe extern "C" fn(c_int) -> *const c_char;

    struct Lib {
        new: New,
        read: ReadFn,
        free: Free,
        strerror: Option<StrError>,
    }

    /// libpulse-simple's functions, looked up once (the library is never closed).
    fn lib() -> Result<&'static Lib, String> {
        static LIB: OnceLock<Result<Lib, String>> = OnceLock::new();
        // SAFETY: the names are NUL-terminated; each symbol found is transmuted to the signature
        // libpulse-simple's header gives it, and the library is never closed.
        LIB.get_or_init(|| unsafe {
            let handle = libc::dlopen(c"libpulse-simple.so.0".as_ptr(), libc::RTLD_NOW);
            if handle.is_null() {
                return Err(
                    "no libpulse-simple.so.0 (PulseAudio's or PipeWire's client library)".into(),
                );
            }
            let find = |name: &CStr| {
                let f = libc::dlsym(handle, name.as_ptr());
                (!f.is_null()).then_some(f)
            };
            let missing = |name: &str| format!("libpulse-simple has no {name}");
            let new = find(c"pa_simple_new").ok_or_else(|| missing("pa_simple_new"))?;
            let read = find(c"pa_simple_read").ok_or_else(|| missing("pa_simple_read"))?;
            let free = find(c"pa_simple_free").ok_or_else(|| missing("pa_simple_free"))?;
            let strerror = find(c"pa_strerror");
            Ok(Lib {
                new: std::mem::transmute::<*mut c_void, New>(new),
                read: std::mem::transmute::<*mut c_void, ReadFn>(read),
                free: std::mem::transmute::<*mut c_void, Free>(free),
                strerror: strerror.map(|f| std::mem::transmute::<*mut c_void, StrError>(f)),
            })
        })
        .as_ref()
        .map_err(Clone::clone)
    }

    fn says(lib: &Lib, error: c_int) -> String {
        match lib.strerror {
            // SAFETY: pa_strerror takes any code and returns null or a static NUL-terminated
            // string.
            Some(f) => unsafe {
                let text = f(error);
                if text.is_null() {
                    format!("error {error}")
                } else {
                    CStr::from_ptr(text).to_string_lossy().into_owned()
                }
            },
            None => format!("error {error}"),
        }
    }

    struct Monitor {
        lib: &'static Lib,
        stream: *mut c_void,
        buffer: Vec<f32>,
    }

    // The stream is the capture thread's alone.
    unsafe impl Send for Monitor {}

    /// Whether the system lets Termpaper capture its sound without asking: not asked here.
    #[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
    pub fn allowed() -> Option<bool> {
        None
    }

    pub fn open() -> Result<Box<dyn Source>, String> {
        let lib = lib()?;
        let (name, stream_name, device) = (c"Termpaper", c"Background sound", c"@DEFAULT_MONITOR@");
        let spec = SampleSpec {
            format: FLOAT32LE,
            rate: RATE,
            channels: 1,
        };
        let attr = BufferAttr {
            maxlength: u32::MAX,
            tlength: u32::MAX,
            prebuf: u32::MAX,
            minreq: u32::MAX,
            fragsize: (CHUNK * 4) as u32,
        };
        let mut error: c_int = 0;
        // SAFETY: every pointer is to a live NUL-terminated string or struct, or null where
        // allowed.
        let stream = unsafe {
            (lib.new)(
                std::ptr::null(),
                name.as_ptr(),
                RECORD,
                device.as_ptr(),
                stream_name.as_ptr(),
                &spec,
                std::ptr::null(),
                &attr,
                &mut error,
            )
        };
        if stream.is_null() {
            return Err(format!("the sound server's monitor: {}", says(lib, error)));
        }
        Ok(Box::new(Monitor {
            lib,
            stream,
            buffer: vec![0.0; CHUNK],
        }))
    }

    impl Source for Monitor {
        fn rate(&self) -> u32 {
            RATE
        }

        fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
            let mut error: c_int = 0;
            // SAFETY: the stream is live and the buffer holds CHUNK f32s, CHUNK * 4 bytes.
            let got = unsafe {
                (self.lib.read)(
                    self.stream,
                    self.buffer.as_mut_ptr().cast(),
                    CHUNK * 4,
                    &mut error,
                )
            };
            if got < 0 {
                return Err(says(self.lib, error));
            }
            out.extend_from_slice(&self.buffer);
            Ok(())
        }
    }

    impl Drop for Monitor {
        fn drop(&mut self) {
            // SAFETY: the stream is live and freed only here, once.
            unsafe { (self.lib.free)(self.stream) };
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    // `allowed` is the dev harness's alone (background.sound).
    #[cfg_attr(not(feature = "dev-harness"), allow(unused_imports))]
    pub use crate::system_sound_mac::{allowed, open};
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod platform {
    use super::Source;

    #[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
    pub fn allowed() -> Option<bool> {
        None
    }

    pub fn open() -> Result<Box<dyn Source>, String> {
        Err("this system's sound cannot be had".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_capture_clock_never_steps_back_and_the_recent_frames_are_the_last_seconds_in_order() {
        let mut last = capture_clock();
        for _ in 0..200 {
            let now = capture_clock();
            assert!(now >= last);
            last = now;
        }
        // Frames heard: kept in order, those older than RECENT dropped; a capture told to stop keeps none.
        state().recent.clear();
        let stop = AtomicBool::new(false);
        let frame = |at: u64| Frame {
            bands: vec![0.0; BANDS],
            level: 0.0,
            at,
        };
        for at in (0..30_000).step_by(1000) {
            keep_heard(&frame(at), &stop);
        }
        let kept: Vec<u64> = state().recent.iter().map(|f| f.at).collect();
        assert_eq!(kept.first(), Some(&8_000));
        assert_eq!(kept.last(), Some(&29_000));
        assert!(kept.windows(2).all(|w| w[0] < w[1]));
        stop.store(true, Ordering::SeqCst);
        keep_heard(&frame(31_000), &stop);
        assert_eq!(state().recent.back().map(|f| f.at), Some(29_000));
        state().recent.clear();
    }

    fn tone(hz: f32, amplitude: f32, rate: u32, n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| amplitude * (std::f32::consts::TAU * hz * i as f32 / rate as f32).sin())
            .collect()
    }

    #[test]
    fn a_tone_lights_its_own_band_and_silence_none() {
        let mut a = Analyzer::new(48_000);
        a.push(&vec![0.0; FFT_SIZE]);
        let quiet = a.frame();
        assert_eq!(quiet.bands.len(), BANDS);
        assert!(quiet.bands.iter().all(|&b| b == 0.0), "{quiet:?}");
        assert_eq!(quiet.level, 0.0);

        let mut a = Analyzer::new(48_000);
        a.push(&tone(1000.0, 0.5, 48_000, FFT_SIZE));
        let f = a.frame();
        let loudest = f
            .bands
            .iter()
            .enumerate()
            .max_by(|x, y| x.1.total_cmp(y.1))
            .unwrap()
            .0;
        // 1 kHz in 30 Hz..16 kHz, log-spaced over 32 bands: band 17.
        let want = (32.0 * (1000.0f32 / 30.0).ln() / (16_000.0f32 / 30.0).ln()) as usize;
        assert!(
            loudest.abs_diff(want) <= 1,
            "band {loudest}, not {want}: {f:?}"
        );
        assert!(f.bands[loudest] > 0.8, "{f:?}");
        assert!(f.bands[2] < 0.2, "{f:?}");
        assert!(f.level > 0.7 && f.level <= 1.0, "{f:?}");
    }

    #[test]
    fn every_band_is_read_from_at_least_a_few_bins() {
        for rate in [44_100, 48_000, 96_000] {
            let a = Analyzer::new(rate);
            assert!(
                a.edges
                    .iter()
                    .all(|&(lo, hi)| hi - lo >= MIN_BINS && lo >= 1 && hi <= FFT_SIZE / 2),
                "{rate}: {:?}",
                a.edges
            );
        }
    }

    #[test]
    fn white_noise_reads_alike_in_the_low_middle_and_high_bands() {
        for amplitude in [0.02f32, 0.2, 0.9] {
            let mut a = Analyzer::new(48_000);
            let mut n = 7u32;
            let noise: Vec<f32> = (0..FFT_SIZE)
                .map(|_| {
                    n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    ((n >> 9) as f32 / (1u32 << 23) as f32 - 0.5) * 2.0 * amplitude
                })
                .collect();
            a.push(&noise);
            let f = a.frame();
            let mean =
                |r: std::ops::Range<usize>| f.bands[r.clone()].iter().sum::<f32>() / r.len() as f32;
            let (low, mid, high) = (mean(0..8), mean(8..20), mean(20..32));
            assert!(
                (low - mid).abs() < 0.1 && (mid - high).abs() < 0.1 && (low - high).abs() < 0.1,
                "{amplitude}: {low} {mid} {high}"
            );
        }
    }

    #[test]
    fn bands_rise_at_once_and_fall_slowly() {
        let mut a = Analyzer::new(44_100);
        a.push(&tone(100.0, 0.8, 44_100, FFT_SIZE));
        let loud = a.frame();
        a.push(&vec![0.0; FFT_SIZE]);
        let after = a.frame();
        let b = loud
            .bands
            .iter()
            .enumerate()
            .max_by(|x, y| x.1.total_cmp(y.1))
            .unwrap()
            .0;
        assert!(after.bands[b] > 0.5 * loud.bands[b] && after.bands[b] < loud.bands[b]);
        assert!(after.level < loud.level && after.level > 0.0);
    }

    #[test]
    fn every_band_has_bins_of_its_own_range() {
        for rate in [22_050, 44_100, 48_000, 96_000] {
            let a = Analyzer::new(rate);
            assert_eq!(a.edges.len(), BANDS);
            for (i, &(lo, hi)) in a.edges.iter().enumerate() {
                assert!(
                    lo >= 1 && lo < hi && hi <= FFT_SIZE / 2,
                    "{rate}: band {i} {lo}..{hi}"
                );
            }
        }
    }

    /// The system's own sound can be had here: run by hand (`--ignored`), as it opens the real device.
    #[test]
    #[ignore]
    fn the_systems_sound_can_be_had() {
        let mut source = platform::open().unwrap();
        let mut samples = Vec::new();
        let end = Instant::now() + Duration::from_millis(400);
        while Instant::now() < end {
            source.read(&mut samples).unwrap();
        }
        assert!(source.rate() >= 8000);
        println!("{} Hz, {} samples in 400 ms", source.rate(), samples.len());
    }

    #[test]
    fn the_made_up_sound_has_a_beat_in_the_low_bands() {
        let mut s = Synthetic::default();
        let mut a = Analyzer::new(s.rate());
        let mut buf = Vec::new();
        let mut lows = Vec::new();
        let end = Instant::now() + Duration::from_millis(600);
        while Instant::now() < end {
            buf.clear();
            s.read(&mut buf).unwrap();
            a.push(&buf);
            lows.push(a.frame().bands[3]);
        }
        let (lo, hi) = lows
            .iter()
            .fold((1.0f32, 0.0f32), |(l, h), &v| (l.min(v), h.max(v)));
        assert!(hi > 0.5 && hi - lo > 0.1, "{lo}..{hi}");
    }

    /// `seconds` of the made-up music at `level` through the gain and the analyzer, a frame every 33 ms
    /// (1584 samples): the frames.
    fn leveled(level: f32, seconds: f32, gain: bool) -> Vec<Frame> {
        let mut s = Synthetic {
            level,
            ..Synthetic::default()
        };
        let mut agc = Agc::new(48_000);
        let mut a = Analyzer::new(48_000);
        let mut frames = Vec::new();
        for _ in 0..(seconds * 30.3) as usize {
            let mut buf: Vec<f32> = (0..1584).map(|_| s.next_sample()).collect();
            if gain {
                agc.process(&mut buf);
            }
            a.push(&buf);
            frames.push(a.frame());
        }
        frames
    }

    fn mean_band(frames: &[Frame]) -> f32 {
        frames
            .iter()
            .map(|f| f.bands.iter().sum::<f32>() / BANDS as f32)
            .sum::<f32>()
            / frames.len() as f32
    }

    #[test]
    fn loud_and_quiet_music_give_the_same_bands_once_leveled() {
        // The same music at its own level and 30 dB quieter: without the gain the quiet one's bands are far
        // lower; with it, after a few seconds, each band's mean is within a small ratio of the loud one's.
        let raw_loud = mean_band(&leveled(1.0, 4.0, false)[60..]);
        let raw_quiet = mean_band(&leveled(0.03, 4.0, false)[60..]);
        assert!(raw_loud - raw_quiet > 0.2, "{raw_loud} {raw_quiet}");
        let loud = leveled(1.0, 10.0, true);
        let quiet = leveled(0.03, 10.0, true);
        let (loud, quiet) = (&loud[150..], &quiet[150..]);
        for b in 0..BANDS {
            let l = loud.iter().map(|f| f.bands[b]).sum::<f32>() / loud.len() as f32;
            let q = quiet.iter().map(|f| f.bands[b]).sum::<f32>() / quiet.len() as f32;
            if l > 0.05 || q > 0.05 {
                assert!(
                    q / l > 0.95 && q / l < 1.05,
                    "band {b}: loud {l}, quiet {q}"
                );
            }
        }
        let (l, q) = (mean_band(loud), mean_band(quiet));
        assert!((q / l - 1.0).abs() < 0.03, "loud {l}, quiet {q}");
        // Leveled, the bands have room both ways: not pinned at the top, not lost at the bottom.
        assert!(l > 0.25 && l < 0.7, "{l}");
        let level = loud.iter().map(|f| f.level).sum::<f32>() / loud.len() as f32;
        assert!(level > 0.2 && level < 0.6, "{level}");
    }

    #[test]
    fn the_gain_follows_a_change_of_level_within_seconds() {
        // Loud, then 30 dB quieter: the quiet part's bands come back to the loud part's within about 10 s.
        let mut s = Synthetic::default();
        let mut agc = Agc::new(48_000);
        let mut a = Analyzer::new(48_000);
        let mut means = Vec::new();
        for i in 0..(30.3 * 25.0) as usize {
            if i == (30.3 * 8.0) as usize {
                s.level = 0.03;
            }
            let mut buf: Vec<f32> = (0..1584).map(|_| s.next_sample()).collect();
            agc.process(&mut buf);
            a.push(&buf);
            means.push(a.frame().bands.iter().sum::<f32>() / BANDS as f32);
        }
        let avg = |r: std::ops::Range<usize>| means[r.clone()].iter().sum::<f32>() / r.len() as f32;
        let before = avg(150..240);
        let after = avg(600..750);
        assert!((after / before - 1.0).abs() < 0.05, "{before} {after}");
        assert!(agc.gain_db() > 15.0, "{}", agc.gain_db());
    }

    #[test]
    fn silence_stays_silent_and_a_faint_hiss_is_not_raised_to_music() {
        let mut agc = Agc::new(48_000);
        let mut a = Analyzer::new(48_000);
        for _ in 0..300 {
            let mut buf = vec![0.0f32; 1584];
            agc.process(&mut buf);
            assert!(buf.iter().all(|&x| x == 0.0));
            a.push(&buf);
        }
        let f = a.frame();
        assert!(f.bands.iter().all(|&b| b == 0.0) && f.level == 0.0, "{f:?}");
        // White noise 70 dB down: the gain no more than its ceiling, the bands still near nothing.
        let mut agc = Agc::new(48_000);
        let mut a = Analyzer::new(48_000);
        let mut n = 11u32;
        let mut f = a.frame();
        for _ in 0..300 {
            let mut buf: Vec<f32> = (0..1584)
                .map(|_| {
                    n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    ((n >> 9) as f32 / (1u32 << 23) as f32 - 0.5) * 2.0 * 10f32.powf(-70.0 / 20.0)
                })
                .collect();
            agc.process(&mut buf);
            a.push(&buf);
            f = a.frame();
        }
        assert!(agc.gain_db() <= MAX_GAIN_DB + 0.01, "{}", agc.gain_db());
        assert!(f.bands.iter().all(|&b| b < 0.1), "{f:?}");
        assert!(f.level < 0.1, "{f:?}");
    }

    #[test]
    fn the_made_up_sound_is_never_given_unless_the_harness_asks() {
        // The made-up sound is the harness's alone: Termpaper starts with it off (the system's sound, or
        // nothing), so a page never hears a beat that is not playing.
        assert_eq!(State::default().synthetic, Synth::Off);
    }
}
